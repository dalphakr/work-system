import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type SessionRequestItem,
  sessionRequestCommands,
  sessionRequestDisplay,
  sessionRequestRef,
} from "@work-system/protocol/session-requests";
import {
  type McpInputResponse,
  McpRequestCard,
  RequestFrame,
  type RequestStatus,
} from "@work-system/ui/patterns/agent/index";
import { ComposerRequestNotice } from "@work-system/ui/patterns/composer/composer-agent-run";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { ScreenProps } from "../../feature";
import { createUuid } from "../../uuid";
import { hasLocalRuntime, localCommand } from "../local/client";
import { mcpFields } from "./agent-run-cards";
import { key } from "./data";
import { sessionCardId } from "./notice-target";
import { UserVerificationCard } from "./user-verification-card";

export { sessionCardId };

const localRows = z.object({
  rows: sessionRequestRef
    .extend({
      threadId: z.uuid(),
      revision: z.int(),
      state: z.enum(["pending", "answered", "declined", "canceled", "expired"]),
      display: sessionRequestDisplay,
      canRespond: z.boolean(),
      params: z
        .object({
          url: z.string().optional(),
          requestedSchema: z.unknown().optional(),
        })
        .optional(),
    })
    .strip()
    .array(),
});
type LocalRequest = z.output<typeof localRows>["rows"][number];
type SessionCard = Pick<
  SessionRequestItem,
  "display" | "state" | "revision"
> & {
  deviceName?: string;
  local?: LocalRequest;
};

export function useSessionRequestCards(
  p: ScreenProps,
  aiThreadId?: string,
  serverAvailable = true,
) {
  const cache = useQueryClient();
  const scope = [...key(p), "session-requests", aiThreadId];
  const desktop = hasLocalRuntime();
  const shared = useQuery({
    queryKey: [...scope, "shared"],
    enabled: !!aiThreadId && serverAvailable,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!aiThreadId) return [];
      const items: SessionRequestItem[] = [];
      let after = 0;
      while (true) {
        const page = await p.command(
          sessionRequestCommands.list,
          { aiThreadId, after },
          signal,
        );
        items.push(...page.items);
        if (!page.hasMore || page.nextCursor <= after) return items;
        after = page.nextCursor;
      }
    },
  });
  const local = useQuery({
    queryKey: [...scope, "local"],
    enabled: !!aiThreadId && desktop,
    networkMode: "always",
    retry: false,
    refetchInterval: (query) => (query.state.error ? false : 900),
    queryFn: async () =>
      localRows.parse(
        await localCommand("local.agent.sessionRequests", {
          threadId: aiThreadId,
          expectedMemberId: p.session.member.id,
        }),
      ).rows,
  });
  const rows = new Map<string, SessionCard>();
  for (const row of serverAvailable ? (shared.data ?? []) : [])
    rows.set(sessionCardId(row), row);
  for (const row of desktop ? (local.data ?? []) : []) {
    const id = sessionCardId(row);
    const remote = rows.get(id);
    if (!remote || row.revision >= remote.revision)
      rows.set(id, { ...row, local: row, deviceName: remote?.deviceName });
  }

  const [area, setArea] = useState<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState<Record<string, boolean>>({});
  const ids = JSON.stringify([...rows.keys()]);
  useEffect(() => {
    if (!area || typeof IntersectionObserver !== "function") return;
    const watch = new IntersectionObserver(
      (entries) => {
        setVisible((previous) => ({
          ...previous,
          ...Object.fromEntries(
            entries.map(({ target, isIntersecting }) => [
              target.getAttribute("data-thread-link"),
              isIntersecting,
            ]),
          ),
        }));
      },
      { threshold: 0.5 },
    );
    for (const card of area.querySelectorAll("[data-thread-link]"))
      watch.observe(card);
    return () => watch.disconnect();
  }, [area, ids]);
  const reveal = useCallback(
    (id: string) => {
      const cards = area?.querySelectorAll<HTMLElement>("[data-request-id]");
      const card =
        cards &&
        Array.from(cards).find(
          (candidate) => candidate.dataset.requestId === id,
        );
      card?.scrollIntoView({ block: "center" });
      card?.focus({ preventScroll: true });
    },
    [area],
  );
  const target = p.location.replyId;
  useEffect(() => {
    if (!target?.startsWith("session-request:") || p.focused === false) return;
    const frame = requestAnimationFrame(() => reveal(target));
    return () => cancelAnimationFrame(frame);
  }, [target, ids, reveal, p.focused]);
  const pending = [...rows]
    .filter(([, row]) => row.state === "pending")
    .map(([id]) => ({
      requestId: id,
      kind: "question" as const,
      inView: visible[id] ?? false,
    }))
    .sort((a, b) => Number(a.inView) - Number(b.inView));
  return {
    cards: rows.size ? (
      <div ref={setArea} className="space-y-2 px-4 py-2">
        {[...rows].map(([id, row]) => (
          <div key={id} data-thread-link={id}>
            <SessionMcpCard
              id={id}
              row={row}
              memberId={p.session.member.id}
              refresh={() => cache.invalidateQueries({ queryKey: scope })}
            />
          </div>
        ))}
      </div>
    ) : undefined,
    notice: pending.length ? (
      <ComposerRequestNotice pending={pending} onReveal={reveal} />
    ) : undefined,
  };
}

function SessionMcpCard({
  id,
  row,
  memberId,
  refresh,
}: {
  id: string;
  row: SessionCard;
  memberId: string;
  refresh: () => Promise<void>;
}) {
  const { display, local, state } = row;
  const canRespond = state === "pending" && !!local?.canRespond;
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const flight = useRef(false);
  const queued = useRef<{
    responseId: string;
    result: McpInputResponse;
  } | null>(null);
  const status: RequestStatus =
    state === "pending"
      ? canRespond
        ? "pending"
        : "other-device"
      : state === "declined"
        ? "answered"
        : state;
  useEffect(() => {
    if (state !== "pending") queued.current = null;
  }, [state]);

  async function send(result?: McpInputResponse) {
    if (!canRespond || !local || flight.current) return;
    if (result) queued.current = { responseId: createUuid(), result };
    const response = queued.current;
    if (!response) return;
    flight.current = true;
    setSending(true);
    setFailed(false);
    try {
      await localCommand("local.agent.respondSessionRequest", {
        threadId: local.threadId,
        expectedMemberId: memberId,
        sessionRef: local.sessionRef,
        requestId: local.requestId,
        ...response,
      });
      queued.current = null;
    } catch {
      setFailed(true);
    } finally {
      await refresh();
      flight.current = false;
      setSending(false);
    }
  }

  const props = {
    id,
    status,
    deviceName: canRespond ? undefined : row.deviceName,
    serverName: display.serverName,
    message: display.message,
    sending,
    sendError: failed ? "Couldn't send this response." : undefined,
    onRetry: failed && canRespond ? () => void send() : undefined,
    onRespond: canRespond
      ? (result: McpInputResponse) => void send(result)
      : undefined,
    answeredAction: state === "declined" ? ("decline" as const) : undefined,
  };
  const mode = display.mode;
  if (mode === "url" && (display.origin || local?.params?.url))
    return (
      <McpRequestCard
        {...props}
        mode="url"
        url={local?.params?.url ?? display.origin ?? ""}
      />
    );

  if (mode === "form" || mode === "openai/form" || mode === "openaiForm") {
    const requestFields =
      canRespond && local?.params?.requestedSchema
        ? mcpFields(local.params.requestedSchema)
        : mcpFields({
            required: display.fields
              ?.filter((field) => field.required)
              .map((field) => field.id),
            properties: Object.fromEntries(
              (display.fields ?? []).map((field) => [
                field.id,
                {
                  title: field.label,
                  description: field.description,
                  type: field.type,
                  enum: field.options,
                  isSecret: field.secret,
                },
              ]),
            ),
          });
    const fields = requestFields.map((field) =>
      display.fields?.some(({ id, secret }) => id === field.key && secret)
        ? {
            key: field.key,
            label: field.label,
            description: field.description,
            required: field.required,
            kind: "text" as const,
            isSecret: true,
          }
        : field,
    );
    return (
      <>
        <McpRequestCard {...props} mode={mode} fields={fields} />
        {display.answers && (
          <dl className="mt-2 grid gap-1 text-sm">
            {(display.fields ?? [])
              .filter((field) => Object.hasOwn(display.answers ?? {}, field.id))
              .map((field) => (
                <div key={field.id} className="wrap-anywhere">
                  <dt className="font-medium">{field.label ?? field.id}</dt>
                  <dd>{String(display.answers?.[field.id] ?? "")}</dd>
                </div>
              ))}
          </dl>
        )}
      </>
    );
  }
  if (mode === "openai/userVerification") {
    // The local device sends the one-line title first, then the description.
    const [title = "", ...description] = display.message.split("\n");
    return (
      <UserVerificationCard
        id={id}
        status={status}
        deviceName={props.deviceName}
        sending={sending}
        sendError={props.sendError}
        onRetry={props.onRetry}
        serverName={display.serverName}
        title={title || "Verify your identity"}
        description={description.join("\n") || undefined}
        answeredAction={props.answeredAction}
        onRespond={props.onRespond}
      />
    );
  }
  return (
    <RequestFrame
      id={id}
      kindLabel="MCP input"
      source={display.serverName}
      status={status}
      deviceName={props.deviceName}
      title={display.message}
    >
      <p>Unsupported response format</p>
    </RequestFrame>
  );
}
