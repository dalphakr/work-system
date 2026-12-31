import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { queryOptions } from "@tanstack/react-query";
import type {
  RecordingConfirmation,
  RecordingSelection,
  TranscriptionClient,
} from "@work-system/protocol/transcription-client";
import type { TranscriptionModel } from "@work-system/protocol/transcriptions";
import { useSyncExternalStore } from "react";
import type { ScreenProps } from "../../../feature";
import { workspaceOrigin } from "../../../registered-workspaces";
import { captureError } from "./client";

type Available = Awaited<ReturnType<TranscriptionClient["models"]>>;
export type Choice = Pick<RecordingConfirmation, "name" | "costNotice"> & {
  value: string;
  model: TranscriptionModel;
};

export function modelChoices(models?: Available): Choice[] {
  if (!models) return [];
  const workspace = models.workspaceChoices?.length
    ? models.workspaceChoices
    : models.workspace
      ? [models.workspace]
      : [];
  const choices: Choice[] = [];
  for (const { name, selectionKey, costNotice } of workspace) {
    if (!selectionKey) continue;
    choices.push({
      value: `workspace:${selectionKey}`,
      name,
      costNotice,
      model: { scope: "workspace", selectionKey },
    });
  }
  for (const { name, aiModelId, modelId, costNotice } of models.personal) {
    choices.push({
      value: `personal:${aiModelId}:${modelId}`,
      name,
      costNotice,
      model: { scope: "personal", aiModelId, modelId },
    });
  }
  return choices;
}

// A local hint can only match an already permitted, economical entry.
// Never persist the registration, model name or either recording permission.
function fingerprint(text: string) {
  return bytesToHex(sha256(new TextEncoder().encode(text)));
}

export function modelPreference(
  session: ScreenProps["session"],
  isPrivate: boolean,
) {
  const scope = JSON.stringify([
    workspaceOrigin(),
    session.workspace.id,
    session.member.id,
    isPrivate,
  ]);
  const key = `transcription-choice:${fingerprint(scope)}`;
  return {
    read(choices: Choice[]) {
      try {
        const hint = localStorage.getItem(key);
        if (hint)
          return choices.find(
            (choice) =>
              !choice.costNotice && fingerprint(choice.value) === hint,
          );
      } catch {
        // Optional device preferences may be disabled.
      }
    },
    save(choice: Choice) {
      if (choice.costNotice) return;
      try {
        localStorage.setItem(key, fingerprint(choice.value));
      } catch {
        // The recording is independent of local preferences.
      }
    },
  };
}

export function displayedChoice(
  choices: Choice[],
  isPrivate: boolean,
  explicit?: string,
  remembered?: Choice,
) {
  if (explicit) return choices.find((item) => item.value === explicit);
  if (remembered) return remembered;
  const economical = choices.filter((choice) => !choice.costNotice);
  if (!economical.length) return choices.length === 1 ? choices[0] : undefined;
  const preferred = isPrivate ? "personal" : "workspace";
  return (
    economical.find(({ model }) => model.scope === preferred) ?? economical[0]
  );
}

export type Receipt = RecordingSelection & {
  createdAt: string;
  durationMs: number;
};

export type Decision = RecordingSelection & {
  receipt?: Receipt;
  incomplete?: boolean;
  explicit?: string;
  submitting?: boolean;
  queued?: boolean;
  queuedName?: string;
  error?: string;
};

// Scope both the local echo and the in-progress choice to the actual recorder
// instance. A tab, composer, or optimistic row can unmount before the first
// server response. Only the recording vault knows if a choice is still open.
let sequence = 0;
class RecordingDecisions {
  readonly id = ++sequence;
  private records = new Map<string, Decision>();
  private listeners = new Set<() => void>();
  private client: TranscriptionClient;
  constructor(client: TranscriptionClient) {
    this.client = client;
  }
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  snapshot = () => this.records;
  private set(rootId: string, next?: Decision) {
    this.records = new Map(this.records);
    if (next) this.records.set(rootId, next);
    else this.records.delete(rootId);
    for (const notify of this.listeners) notify();
  }
  stop(recording: RecordingSelection) {
    const { elapsedMs, incomplete } = this.client.snapshot();
    this.set(recording.rootId, {
      ...recording,
      incomplete,
      receipt: {
        ...recording,
        createdAt: new Date().toISOString(),
        durationMs: elapsedMs,
      },
    });
  }
  acknowledge(rootId: string, selecting: boolean, incomplete?: boolean) {
    const current = this.records.get(rootId);
    if (!current) return;
    if (!selecting) this.set(rootId, undefined);
    else if (current.receipt || (incomplete && !current.incomplete))
      this.set(rootId, {
        ...current,
        receipt: undefined,
        incomplete: current.incomplete || incomplete,
      });
  }
  async refresh(rootId: string, channelId: string, failure?: string) {
    const previous = this.records.get(rootId);
    if (previous?.submitting && !failure) return;
    let selection: RecordingSelection | undefined;
    try {
      selection = await this.client.getSelection(rootId);
    } catch (reason) {
      if (previous && this.records.get(rootId) === previous)
        this.set(rootId, {
          ...previous,
          submitting: false,
          error: captureError(reason),
        });
      return;
    }
    const current = this.records.get(rootId);
    if (
      current?.submitting !== previous?.submitting ||
      current?.queued !== previous?.queued ||
      (!!previous && !current)
    )
      return;
    if (
      !selection ||
      selection.channelId !== channelId ||
      selection.rootId !== rootId
    ) {
      if (current && !current.queued) this.set(rootId, undefined);
      return selection === undefined ? "absent" : undefined;
    }
    this.set(rootId, {
      ...current,
      ...selection,
      expires: selection.expires ?? current?.expires,
      error: failure ?? current?.error,
      submitting: false,
      queued: false,
      queuedName: undefined,
    });
  }
  choose(rootId: string, value: string) {
    const current = this.records.get(rootId);
    if (current && !current.submitting && !current.queued)
      this.set(rootId, { ...current, explicit: value, error: undefined });
  }
  async organize(recording: Decision, choice: Choice) {
    const { rootId, isPrivate } = recording;
    if (
      (recording.expires !== undefined && recording.expires <= Date.now()) ||
      this.records.get(rootId) !== recording ||
      recording.submitting ||
      recording.queued
    )
      return;
    // The displayed destination, cost and audience apply only to this click.
    const model: TranscriptionModel = {
      ...choice.model,
      ...(choice.model.scope === "workspace" &&
        isPrivate && { allowPrivate: true as const }),
      ...(choice.costNotice && { confirmedCost: true as const }),
    };
    this.set(rootId, {
      ...recording,
      explicit: choice.value,
      submitting: true,
      error: undefined,
    });
    try {
      await this.client.organize(rootId, model);
      const current = this.records.get(rootId);
      if (current?.submitting)
        this.set(rootId, {
          ...current,
          submitting: false,
          queued: true,
          queuedName: choice.name,
        });
      return true;
    } catch (reason) {
      await this.refresh(rootId, recording.channelId, captureError(reason));
    }
  }
}

const decisions = new WeakMap<TranscriptionClient, RecordingDecisions>();

export function recordingDecisions(client: TranscriptionClient) {
  let store = decisions.get(client);
  if (!store) {
    store = new RecordingDecisions(client);
    decisions.set(client, store);
  }
  return store;
}

export function useDecisions(client: TranscriptionClient) {
  const store = recordingDecisions(client);
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}

export function recordingModels(
  client: TranscriptionClient,
  channelId: string,
) {
  return queryOptions({
    queryKey: [
      "transcription-models",
      recordingDecisions(client).id,
      channelId,
    ],
    queryFn: () => client.models(channelId),
    staleTime: 60_000,
    retry: false,
    networkMode: "always",
  });
}
