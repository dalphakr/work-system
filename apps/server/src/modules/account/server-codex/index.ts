import {
  type AccountWindow,
  accountWindows,
  mergeAccountWindows,
} from "@work-system/protocol/account-windows";
import {
  modelEfforts,
  type serverModelOption,
} from "@work-system/protocol/server-codex";
import { z } from "zod";
import { CommandError } from "../../../registry.ts";
import { type Connection, withConnection } from "./rpc.ts";
import { streamTextTurn } from "./text-turn.ts";
export async function account(conn: Connection) {
  const result = await conn.rpc("account/read", { refreshToken: false });
  if (result.account === null) return null;
  return z
    .object({
      type: z.literal("chatgpt"),
      email: z.string().nullish(),
      planType: z.string().nullish(),
    })
    .parse(result.account);
}
async function requireLogin(conn: Connection) {
  if (!(await account(conn)))
    throw new CommandError(
      "server_codex_signed_out",
      "Sign in to Codex on the server first.",
      409,
    );
}
export function serverModels(homeId: string) {
  return withConnection(homeId, async (conn) => {
    await requireLogin(conn);
    const models: z.output<typeof serverModelOption>[] = [];
    let cursor: string | null = null;
    const seen = new Set<string>();
    do {
      const page = z
        .object({
          data: z.array(
            z.object({
              id: z.string(),
              model: z.string().optional(),
              displayName: z.string(),
              hidden: z.boolean().optional(),
              supportedReasoningEfforts: z
                .array(z.object({ reasoningEffort: z.string() }))
                .optional(),
            }),
          ),
          nextCursor: z.string().nullish(),
        })
        .parse(
          await conn.rpc("model/list", {
            modelProvider: "openai",
            limit: 100,
            cursor,
          }),
        );
      for (const m of page.data)
        if (!m.hidden)
          models.push({
            id: m.model ?? m.id,
            displayName: m.displayName,
            efforts: modelEfforts.safeParse(
              m.supportedReasoningEfforts?.map(
                ({ reasoningEffort }) => reasoningEffort,
              ),
            ).data,
          });
      cursor = page.nextCursor ?? null;
      if (cursor && seen.has(cursor))
        throw new Error("Invalid model catalog cursor");
      if (cursor) seen.add(cursor);
    } while (cursor);
    return models;
  });
}
export async function sampleText(
  homeId: string,
  model: string,
  prompt: string | (() => Promise<string>),
  signal?: AbortSignal,
  onText?: (text: string) => Promise<void>,
  reportLimits?: (windows: AccountWindow[]) => void,
) {
  return withConnection(homeId, async (conn) => {
    signal?.throwIfAborted();
    await requireLogin(conn);
    let windows: AccountWindow[] = [];
    conn.onLimits = (params) => {
      windows = accountWindows(
        windows,
        params,
        new Date().toISOString(),
        false,
      );
      if (windows.length) reportLimits?.(windows);
    };
    try {
      return await streamTextTurn(conn, model, prompt, onText, signal);
    } finally {
      if (reportLimits && !conn.closed && !signal?.aborted) {
        const beforeRead = windows;
        const started = new Date().toISOString();
        const latest = await conn
          .rpc("account/rateLimits/read", {}, 2000)
          .catch(() => null);
        const read = accountWindows(beforeRead, latest, started, false);
        windows = mergeAccountWindows(
          read,
          windows.filter((w) => !beforeRead.includes(w)),
        );
      }
      if (windows.length) reportLimits?.(windows);
    }
  });
}
