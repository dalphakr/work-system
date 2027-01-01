import { createHmac, timingSafeEqual } from "node:crypto";
import { session } from "@work-system/db/schema/account";
import { threads, transcriptPosts } from "@work-system/db/schema/conversations";
import { transcriptionCommands as commands } from "@work-system/protocol/transcriptions";
import { and, eq, exists, gt, inArray, sql } from "drizzle-orm";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { deriveSecretKey } from "../../secret-key.ts";
import { currentRequest } from "../account/request.ts";
import { type Channel, denied, missing } from "../conversations/access.ts";

type Scope = { workspaceId: string; memberId: string };
type Sync = z.infer<typeof commands.sync.output>;
type Host = Scope & { sessionId: string; name: string; expires: number };
type Pair = Scope &
  Sync & {
    channelId: string;
    hostId: string;
    hostSession: string;
    requester: string;
    remoteStop?: boolean;
    lastController: number;
    lastHost: number;
    expires: number;
  };

function unavailable(): never {
  throw new CommandError(
    "unavailable",
    "The Mac connection ended. Check that both devices are signed in.",
    409,
  );
}
function busy(): never {
  throw new CommandError("conflict", "Another meeting is using this Mac.", 409);
}
function sameUser(ctx: CommandContext, owner: Scope) {
  return (
    ctx.actor.memberId === owner.memberId &&
    ctx.actor.workspaceId === owner.workspaceId
  );
}
function closed(pair: Pair) {
  return (
    pair.phase === "posted" ||
    pair.phase === "discarded" ||
    pair.phase === "declined"
  );
}

// Provisional captions belong only to two explicit logins, not to a channel.
// There are no workspace events or persisted drafts for this short-lived link.
// If the server restarts the recording device retains its own local recording.
export function registerPairing(
  registry: Registry,
  account: (ctx: CommandContext, expected: Scope) => void,
  channel: (ctx: CommandContext, channelId: string) => Promise<Channel>,
) {
  const hosts = new Map<string, Host>();
  const pairs = new Map<string, Pair>();
  let cleanup: ReturnType<typeof setTimeout> | undefined;
  function expire() {
    const now = Date.now();
    for (const [key, host] of hosts) if (host.expires <= now) hosts.delete(key);
    for (const [key, link] of pairs) if (link.expires <= now) pairs.delete(key);
    if (!cleanup && (hosts.size || pairs.size)) {
      cleanup = setTimeout(() => {
        cleanup = undefined;
        expire();
      }, 15_000);
      cleanup.unref();
    }
  }
  function active(hostId: string) {
    return [...pairs.entries()].find(
      ([, p]) => p.hostId === hostId && !closed(p),
    );
  }
  registry.register(commands.available, async (input, ctx) => {
    account(ctx, input);
    expire();
    for (const [hostId, h] of hosts)
      if (
        sameUser(ctx, h) &&
        currentRequest().sessionId !== h.sessionId &&
        !active(hostId)
      )
        return { hostId, macName: h.name };
    return {};
  });
  registry.register(commands.host, async (input, ctx) => {
    account(ctx, input);
    expire();
    const sessionId = currentRequest().sessionId;
    const existing = hosts.get(input.hostId);
    if (
      existing &&
      (existing.sessionId !== sessionId || !sameUser(ctx, existing))
    )
      missing();
    for (const [key, h] of hosts)
      if (h.sessionId === sessionId && key !== input.hostId && !active(key))
        hosts.delete(key);
    hosts.set(input.hostId, {
      ...input,
      sessionId,
      expires: Date.now() + 25_000,
    });
    expire();
    const entry = active(input.hostId);
    if (!entry) return {};
    const [id, p] = entry;
    if (
      p.phase !== "requesting" ||
      p.hostSession !== sessionId ||
      !sameUser(ctx, p)
    )
      return {};
    const ch = await channel(ctx, p.channelId);
    return {
      request: {
        id,
        channelId: ch.id,
        channelName: ch.name,
        isPrivate: p.isPrivate,
      },
    };
  });
  registry.register(commands.request, async (input, ctx) => {
    account(ctx, input);
    await channel(ctx, input.channelId);
    expire();
    const { sessionId } = currentRequest();
    const host = hosts.get(input.hostId);
    if (!host || !sameUser(ctx, host) || host.sessionId === sessionId)
      unavailable();
    const old = pairs.get(input.rootId);
    if (old) {
      if (
        old.requester !== sessionId ||
        old.hostId !== input.hostId ||
        old.channelId !== input.channelId ||
        closed(old)
      )
        unavailable();
      return { rootId: input.rootId };
    }
    if (active(input.hostId)) busy();
    pairs.set(input.rootId, {
      ...input,
      hostSession: host.sessionId,
      requester: sessionId,
      lastController: Date.now(),
      lastHost: Date.now(),
      expires: Date.now() + 90_000,
      phase: "requesting",
      elapsedMs: 0,
      revision: 0,
    });
    return { rootId: input.rootId };
  });
  registry.register(commands.sync, async (input, ctx) => {
    account(ctx, input);
    expire();
    const { sessionId } = currentRequest(),
      p = pairs.get(input.rootId);
    if (
      !p ||
      !sameUser(ctx, p) ||
      (p.hostSession !== sessionId && p.requester !== sessionId)
    )
      unavailable();
    await channel(ctx, p.channelId);
    const receipt = ctx.db
      .select({ id: threads.id })
      .from(threads)
      .innerJoin(transcriptPosts, eq(transcriptPosts.rootId, threads.id))
      .where(
        and(
          eq(threads.id, input.rootId),
          eq(threads.authorId, ctx.actor.memberId),
          eq(threads.channelId, p.channelId),
          eq(threads.isPrivate, p.isPrivate),
          eq(transcriptPosts.source, "mac"),
        ),
      );
    const both = await ctx.db
      .select({
        id: session.id,
        posted:
          p.phase === "stopping" &&
          (input.action === "posted" || (p.remoteStop && p.isPrivate))
            ? exists(receipt)
            : sql<boolean>`false`,
      })
      .from(session)
      .where(
        and(
          eq(session.userId, ctx.actor.memberId),
          inArray(session.id, [p.requester, p.hostSession]),
          gt(session.expiresAt, new Date()),
        ),
      );
    if (both.length !== 2 || pairs.get(input.rootId) !== p) {
      pairs.delete(input.rootId);
      unavailable();
    }
    const postedRoot = both[0]?.posted;
    const host = sessionId === p.hostSession;
    const { action, captions, elapsedMs } = input;
    if (
      !host &&
      (action === "accept" ||
        action === "decline" ||
        action === "discarded" ||
        action === "posted" ||
        captions ||
        elapsedMs !== undefined ||
        input.recovering ||
        input.cannotResume !== undefined ||
        input.awaitingMacConsent !== undefined)
    )
      denied("Confirm on your Mac.");
    // A Stop on the phone can win while the Mac is offline. A restarted
    // recorder cannot honor a frozen public audience for interrupted audio.
    // End that link without issuing a public grant or rebinding its root.
    if (host && input.recovering && p.phase === "stopping" && !p.isPrivate) {
      pairs.delete(input.rootId);
      unavailable();
    }
    const now = Date.now();
    if (host) p.lastHost = now;
    else p.lastController = now;
    // A live host cannot renew the phone's lease. Pausing is fail-safe and
    // resuming requires a new gesture on the device that owns the microphone.
    if (p.phase === "recording" && now - p.lastController > 15_000)
      p.phase = "paused";
    if (p.phase === "recording" && now - p.lastHost > 15_000)
      p.phase = "paused";
    if (!closed(p)) {
      if (p.phase === "stopping") {
        if (
          host &&
          p.remoteStop &&
          p.isPrivate &&
          !postedRoot &&
          p.stopPermit &&
          (action === "discarded" ||
            (action === "discard" && p.awaitingMacConsent))
        ) {
          p.phase = action === "discarded" ? "discarded" : "discarding";
          p.stopPermit = undefined;
          p.captions = undefined;
        } else if (
          action === "discard" ||
          action === "discarded" ||
          (input.isPrivate && !p.isPrivate)
        )
          throw new CommandError(
            "conflict",
            "This transcription is already posting.",
            409,
          );
        if (action === "posted") {
          if (!postedRoot)
            throw new CommandError(
              "conflict",
              "The transcription has not been posted yet.",
              409,
            );
          p.phase = "posted";
        }
      } else if (p.phase === "discarding") {
        if (action === "discarded") p.phase = "discarded";
      } else {
        // Both participants have the same account. Narrowing the audience is
        // irreversible for a linked recording and is frozen when Stop wins.
        if (input.isPrivate) p.isPrivate = true;
        if (p.phase === "requesting") {
          if (action === "accept") {
            if (now - p.lastController > 15_000) unavailable();
            p.phase = "recording";
          } else if (action === "decline") p.phase = "declined";
          else if (action === "discard" || action === "stop")
            p.phase = "discarded";
        } else if (action === "decline") {
          // The host reserved capture before opening the inputs. Opening them
          // may still fail or be canceled at the OS permission prompt.
          p.phase = "declined";
        } else if (action === "discard") {
          p.phase = "discarding";
          p.captions = undefined;
        } else if (action === "stop") {
          p.remoteStop = !host;
          p.phase = "stopping";
        } else if (action === "pause") {
          p.phase = "paused";
          p.resumeRequested = false;
        } else if (action === "resume" && !p.cannotResume) {
          if (host && now - p.lastController <= 15_000) {
            p.phase = "recording";
            p.resumeRequested = false;
          } else if (p.phase === "paused") p.resumeRequested = true;
        }
        if (host && input.cannotResume) {
          p.cannotResume = true;
          if (p.phase === "recording") p.phase = "paused";
        }
      }
      if (closed(p)) {
        p.captions = undefined;
        p.expires = now + 90_000;
      } else if (p.phase !== "requesting") {
        if (host && captions && p.phase !== "discarding") {
          if (captions.reduce((sum, t) => sum + t.text.length, 0) > 64_000)
            throw new CommandError(
              "too_large",
              "Send a smaller caption window.",
              413,
            );
          p.captions = captions;
          p.revision++;
        }
        if (host && elapsedMs !== undefined)
          p.elapsedMs = Math.max(elapsedMs, p.elapsedMs);
        p.expires = Math.min(p.lastController, p.lastHost) + 90_000;
      }
    }
    // Only the Mac knows whether its selected model needs consent. This
    // signal cannot change the audience, issue consent or replace a permit.
    if (p.phase !== "stopping" || !p.remoteStop || !p.isPrivate || postedRoot)
      p.awaitingMacConsent = undefined;
    else if (host && input.awaitingMacConsent !== undefined)
      p.awaitingMacConsent = input.awaitingMacConsent || undefined;
    if (p.phase === "stopping" && host && !p.stopPermit)
      p.stopPermit = issuePermit(p, input.rootId, now);
    return {
      phase: p.phase,
      isPrivate: p.isPrivate,
      elapsedMs: p.elapsedMs,
      revision: p.revision,
      resumeRequested: p.resumeRequested,
      cannotResume: p.cannotResume,
      ...(p.awaitingMacConsent && { awaitingMacConsent: true }),
      ...(host && { stopPermit: p.stopPermit }),
      ...(!host && input.since !== p.revision && { captions: p.captions }),
    };
  });

  return (
    input: z.infer<typeof commands.create.input>,
  ): "create" | "receipt-only" => {
    const link = pairs.get(input.rootId);
    if (input.source !== "mac") {
      if (link || input.stopPermit !== undefined)
        throw new CommandError(
          "conflict",
          "Use the linked recording on your Mac.",
          409,
        );
      return "create";
    }
    if (link && (link.phase === "discarded" || link.phase === "discarding"))
      denied("This recording was discarded.");
    // The signed stop survives a lost Create response and a server restart.
    // It contains no captions, user names or bearer credentials.
    const [timestamp, signature, rest] = input.stopPermit?.split(".") ?? [];
    const issued = Number(timestamp);
    const now = Date.now();
    if (
      !signature ||
      rest !== undefined ||
      !Number.isSafeInteger(issued) ||
      issued > now
    )
      denied("Confirm Stop on the connected Mac.");
    const wanted = issuePermit(input, input.rootId, issued);
    const actual = Buffer.from(input.stopPermit ?? "");
    if (
      actual.length !== Buffer.byteLength(wanted) ||
      !timingSafeEqual(actual, Buffer.from(wanted))
    )
      denied("The recording or its audience changed.");
    // The first claim is time limited. A later choice must also match the
    // digest on the receipt accepted from this same signed-in Mac.
    return now - issued > 86_400_000 ? "receipt-only" : "create";
  };
}
function issuePermit(
  p: Scope & { channelId: string; isPrivate: boolean },
  rootId: string,
  issued: number,
) {
  const { secret, sessionId } = currentRequest();
  const value = JSON.stringify([
    p.workspaceId,
    p.memberId,
    sessionId,
    rootId,
    p.channelId,
    p.isPrivate,
    issued,
  ]);
  return (
    String(issued) +
    "." +
    createHmac("sha256", deriveSecretKey(secret, "transcription-stop"))
      .update(value)
      .digest("base64url")
  );
}
