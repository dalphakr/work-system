import { pullCommands } from "@work-system/protocol/projects";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { failureReason } from "../../action-failure.ts";
import { CommandError, callCommand, parseCommandInput } from "../../api.ts";
import { createUuid } from "../../uuid.ts";
import {
  DescriptionDraft,
  type DescriptionRequest,
} from "./description-draft.ts";

const command = pullCommands.description;
const failed = "Couldn't generate a description.";
const frame = z.discriminatedUnion("type", [
  z.object({ type: z.literal("delta"), text: z.string() }),
  z.object({ type: z.literal("done"), result: z.unknown() }),
  z.object({
    type: z.literal("error"),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
]);
export function readDescription(
  input: z.input<typeof command.input>,
  signal: AbortSignal,
  onText: (text: string) => void,
) {
  return readProjectTextStream(command, input, signal, onText);
}

export async function readProjectTextStream<
  I extends z.ZodType,
  O extends z.ZodType,
>(
  command: { name: string; input: I; output: O },
  input: z.input<I>,
  signal: AbortSignal,
  onText: (text: string) => void,
) {
  const response = await fetch("/api/commands/" + command.name, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/x-ndjson",
    },
    body: JSON.stringify(parseCommandInput(command.input, input)),
    signal,
  });
  if (!response.ok) {
    const err = z
      .object({ error: z.object({ code: z.string(), message: z.string() }) })
      .safeParse(await response.json().catch(() => null));
    throw new CommandError(
      err.data?.error.code ?? "http_error",
      err.data?.error.message ?? "",
      response.status,
    );
  }
  if (!response.body) throw new Error("No response from the model.");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "",
    result: z.infer<typeof command.output> | undefined;
  function emit(line: string) {
    if (!line.trim()) return;
    const f = frame.parse(JSON.parse(line));
    if (f.type === "error")
      throw new CommandError(f.error.code, f.error.message, response.status);
    if (f.type === "done") result = command.output.parse(f.result);
    else onText(f.text);
  }
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += chunk.value;
      let end = buffer.indexOf("\n");
      while (end !== -1) {
        emit(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        end = buffer.indexOf("\n");
      }
    }
    emit(buffer);
    if (result === undefined) throw new Error("The model connection ended.");
    return result;
  } finally {
    reader.releaseLock();
  }
}

function delay(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, 1500);
    signal.addEventListener("abort", stop, { once: true });
  });
}

export function usePullDescription(
  storageKey: string,
  issueId: string,
  enabled: boolean,
  body: string,
  input: () => z.input<typeof command.input>,
  save: (value: string) => void,
) {
  const receipt = useMemo(
    () => new DescriptionDraft("local", storageKey),
    [storageKey],
  );
  const active = useRef<AbortController | null>(null),
    autoStarted = useRef(false);
  const [partial, setPartial] = useState<string | null>(null),
    [error, setError] = useState(""),
    [running, setRunning] = useState(false);
  const discard = (id: string) =>
    callCommand(pullCommands.cancelDescription, {
      issueId,
      requestId: id,
    }).catch(() => {});
  function cancel() {
    const id = receipt.stop();
    active.current?.abort();
    active.current = null;
    setPartial(null);
    setRunning(false);
    setError("");
    autoStarted.current = true;
    if (id) void discard(id);
  }

  async function start(request: DescriptionRequest, resume: boolean) {
    const controller = new AbortController();
    active.current = controller;
    const signal = controller.signal;
    setRunning(true);
    setPartial(resume ? null : "");
    setError("");
    const ownsDraft = () =>
      active.current === controller && receipt.owns(request);
    try {
      let description: string | undefined;
      if (!resume) {
        const answer = await readDescription(
          { ...input(), requestId: request.id },
          signal,
          (text) => {
            if (ownsDraft()) setPartial((prev) => (prev ?? "") + text);
          },
        );
        if (answer.pendingId && answer.pendingId !== request.id)
          throw new Error("Unexpected description request.");
        if (!answer.pendingId) description = answer.description;
      }
      if (description === undefined && ownsDraft()) {
        setPartial(null);
        setError(failed);
        while (ownsDraft()) {
          const status = await callCommand(
            pullCommands.descriptionStatus,
            { issueId, requestId: request.id },
            signal,
          );
          if (status.state === "ready") {
            description = status.description;
            break;
          }
          if (status.state !== "waiting") break;
          await delay(signal);
        }
      }
      if (!ownsDraft()) return;
      if (description !== undefined) {
        save(description);
        setError("");
      }
      // A consumed or terminal request never replaces a later edit, even in another tab.
      receipt.stop();
      void discard(request.id);
    } catch (error) {
      if (ownsDraft()) {
        // A failed job already answers with the same first sentence.
        const reason = failureReason(error);
        setError(reason && reason !== failed ? `${failed} ${reason}` : failed);
        // Preserve the reference on an interrupted read. Reopening the form
        // checks the original receipt without uploading a changed selection.
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        setPartial(null);
        setRunning(false);
      }
    }
  }
  function generate() {
    if (!enabled) return;
    cancel();
    const request = receipt.start(createUuid(), body);
    return start(request, false);
  }
  const begin = useEffectEvent(() => {
    if (autoStarted.current) return;
    const old = receipt.read();
    if (old) {
      autoStarted.current = true;
      if (old.stopped || old.base !== body) {
        void discard(old.id);
        return;
      }
      void start(old, true);
    } else if (!body) void generate();
  });
  useEffect(() => {
    const timer = enabled ? setTimeout(begin, 0) : undefined;
    return () => {
      clearTimeout(timer);
      active.current?.abort();
      active.current = null;
      autoStarted.current = false;
    };
  }, [enabled]);
  useEffect(() => {
    if (!enabled) {
      setRunning(false);
      setPartial(null);
    }
  }, [enabled]);
  return { partial, error, running, generate, cancel };
}
