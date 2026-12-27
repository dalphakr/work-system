import type { HttpBindings } from "@hono/node-server";
import type { Database } from "@work-system/db";
import { members, session } from "@work-system/db/schema/account";
import {
  githubApps,
  githubInstallations,
} from "@work-system/db/schema/projects";
import {
  type ProjectMediaInput,
  projectMediaFormat,
  projectMediaInput,
  projectMediaPath,
  projectMediaRevisionHeader,
} from "@work-system/protocol/project-media";
import { and, eq, gt, sql } from "drizzle-orm";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { ZodError } from "zod";
import { context } from "../../context.ts";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
  type Registry,
} from "../../registry.ts";
import { principal, type RequestState, unauthorized } from "../account/auth.ts";
import { currentRequest, requests } from "../account/request.ts";
import { rangeOf, sliceStream } from "../plugins/media.ts";
import { bindProjectRef } from "../plugins/ref-origin.ts";
import { requireGithubRepository, requireProject } from "./access.ts";
import type { Entry } from "./file-tree.ts";
import { projectMediaIndex, resolveProjectMedia } from "./files.ts";
import {
  GithubError,
  githubApp,
  installationToken,
  readLinkedRepository,
} from "./github.ts";

const missing = () => new CommandError("not_found", "File not found.", 404);
const changed = () =>
  new CommandError("revision_changed", "The file has changed.", 412);

async function bindOrigin(ctx: CommandContext, input: ProjectMediaInput) {
  const origin = await bindProjectRef(ctx, input);
  // A project-history check must never fall back to a PR with the same SHA.
  if (
    (input.ref && !origin) ||
    (input.refOrigin && input.refOrigin.kind !== origin?.kind)
  )
    throw missing();
  return origin;
}

function unsatisfied(size: number) {
  return Response.json(
    {
      error: {
        code: "invalid_range",
        message: "The requested range is outside this file.",
      },
    },
    {
      status: 416,
      headers: {
        "accept-ranges": "bytes",
        "content-range": `bytes */${size}`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    },
  );
}

// Recheck the session and the same owner-specific installation as githubApp
// without reading the App's private key for each chunk. Older installations
// can have only the workspace's primary installation ID.
async function checkLogin(
  ctx: CommandContext,
  sessionId: string,
  repository: string,
  app: { appId: string; installationId: string },
) {
  const [login] = await ctx.db
    .select({
      appId: githubApps.appId,
      primary: githubApps.installationId,
      registered: githubInstallations.installationId,
      suspended: githubInstallations.suspended,
    })
    .from(session)
    .innerJoin(members, eq(members.id, session.userId))
    .leftJoin(githubApps, eq(githubApps.workspaceId, ctx.actor.workspaceId))
    .leftJoin(
      githubInstallations,
      and(
        eq(githubInstallations.workspaceId, githubApps.workspaceId),
        sql`lower(${githubInstallations.accountLogin}) = ${repository.split("/")[0]?.toLowerCase()}`,
      ),
    )
    .where(
      and(
        eq(session.id, sessionId),
        gt(session.expiresAt, new Date()),
        eq(members.id, ctx.actor.memberId),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
      ),
    );
  if (!login) throw unauthorized();
  if (
    login.suspended ||
    login.appId !== app.appId ||
    (login.registered ?? login.primary) !== app.installationId
  )
    throw missing();
  return login.registered;
}

async function openMedia(
  db: Database,
  ctx: CommandContext,
  input: ProjectMediaInput,
  signal: AbortSignal,
  entries: Map<string, Entry>,
) {
  const state = currentRequest();
  const format = projectMediaFormat(input.path);
  if (!format)
    throw new CommandError(
      "unsupported_media_type",
      "Unsupported project media format.",
      415,
    );
  const project = await requireProject(ctx, input.projectId);
  requireGithubRepository(project);
  const app = await githubApp(ctx, project.repository);
  const binding = { appId: app.appId, installationId: app.installationId };
  const registered = await checkLogin(
    ctx,
    state.sessionId,
    project.repository,
    binding,
  );
  const origin = await bindOrigin(ctx, input);
  // A repository name may have been reused since the last project sync.
  const linked = await readLinkedRepository(
    project,
    await installationToken(app),
  );
  if (linked.default_branch !== project.defaultBranch) throw changed();
  signal.throwIfAborted();
  const file = await resolveProjectMedia(ctx, input, entries);
  if (file.size > format.limit)
    throw new CommandError(
      "too_large",
      "This file is too large to preview.",
      413,
      { byteSize: file.size },
    );
  const etag = `"${file.sha}"`;
  const match = state.headers.get("if-match");
  if (match !== null && match !== etag && match !== file.sha) throw changed();
  const range = rangeOf(state.headers.get("range"), file.size);
  if (range === false) return unsatisfied(file.size);
  const start = range?.start ?? 0;
  const end = range?.end ?? file.size - 1;
  const length = end - start + 1;

  // The response outlives the opening transaction. Check the original login,
  // project and installation in a fresh transaction for each delivered slice.
  async function authorize(current: CommandContext, opening = false) {
    signal.throwIfAborted();
    const live = await requireProject(current, input.projectId);
    requireGithubRepository(live);
    if (
      live.repositoryId !== project.repositoryId ||
      live.repository !== project.repository ||
      live.defaultBranch !== project.defaultBranch
    )
      throw missing();
    // Reconfirm GitHub ancestry after opening the immutable blob. Pull visibility
    // is local and can change independently, so rebind that exact PR on every slice.
    if (origin && (opening || origin.kind === "pull"))
      await bindOrigin(current, { ...input, refOrigin: origin });
    if (opening && !origin) {
      const confirmed = await resolveProjectMedia(current, input, entries);
      if (confirmed.sha !== file.sha || confirmed.size !== file.size)
        throw changed();
    }
    const currentRegistration = await checkLogin(
      current,
      state.sessionId,
      live.repository,
      binding,
    );
    if (registered && currentRegistration !== registered) throw missing();
    signal.throwIfAborted();
  }

  // A foreground session revalidates the open document on reconnect and on
  // heartbeat. Recheck access before acknowledging a cached revision. Never
  // use a client's revision as the selector for an upstream read.
  if (!range && input.knownRevision === file.sha) {
    await authorize(ctx, true);
    const headers = state.responseHeaders;
    headers.set("cache-control", "private, no-store");
    headers.set(projectMediaRevisionHeader, file.sha);
    headers.set("etag", etag);
    return new Response(null, { status: 204, headers });
  }
  let upstream: Response | undefined;
  try {
    if (length) upstream = await file.open(range, signal);
    await authorize(ctx, true);
  } catch (error) {
    await upstream?.body?.cancel();
    if (error instanceof GithubError && error.upstreamStatus === 416)
      return unsatisfied(file.size);
    if (!upstream && error instanceof TypeError && !signal.aborted)
      throw new CommandError(
        "github_unreachable",
        "Couldn't reach GitHub",
        502,
      );
    throw error;
  }
  const headers = state.responseHeaders;
  headers.set("content-type", format.type);
  headers.set("content-disposition", "attachment");
  headers.set("content-length", String(length));
  headers.set("accept-ranges", "bytes");
  headers.set("cache-control", "private, no-store");
  headers.set("x-content-type-options", "nosniff");
  headers.set("content-security-policy", "sandbox; default-src 'none'");
  headers.set("referrer-policy", "no-referrer");
  headers.set(projectMediaRevisionHeader, file.sha);
  headers.set("etag", etag);
  if (range) headers.set("content-range", `bytes ${start}-${end}/${file.size}`);
  const init = { status: range ? 206 : 200, headers };
  if (!length) return new Response(null, init);
  if (!upstream?.body) throw missing();
  return new Response(
    sliceStream(
      upstream.body,
      upstream.status === 200 ? start : 0,
      length,
      () =>
        requests.run(state, () =>
          db.transaction((tx) => authorize(context(tx, ctx.actor))),
        ),
    ),
    init,
  );
}

// Cookie-authenticated host route only. No command, plugin grant, or Agent tool.
export function registerProjectMediaHttp(
  app: Hono<{ Bindings: HttpBindings }>,
  db: Database,
  registry: Registry,
  requestState: (request: Request, peer: string) => RequestState,
) {
  const entries = projectMediaIndex(registry);
  app.post(
    projectMediaPath,
    bodyLimit({
      maxSize: 32 * 1024,
      onError: () => {
        throw new CommandError(
          "payload_too_large",
          "Request body is too large.",
          413,
        );
      },
    }),
    async (c) => {
      if (
        c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !==
        "application/json"
      )
        throw new CommandError("invalid_input", "Send a JSON request.", 415);
      const state = requestState(
        c.req.raw,
        c.env.incoming.socket.remoteAddress ?? "",
      );
      if (state.headers.has("authorization"))
        throw new CommandError("forbidden", "Permission denied.", 403);
      const { actor, sessionId } = await db.transaction((tx) =>
        principal(tx, state),
      );
      if (isAgentActor(actor))
        throw new CommandError("forbidden", "Permission denied.", 403);
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        throw new CommandError("invalid_input", "Malformed JSON.");
      }
      const input = projectMediaInput.parse(body);
      const closed = new AbortController();
      c.env.outgoing.once("close", () => closed.abort());
      const signal = AbortSignal.any([closed.signal, c.req.raw.signal]);
      try {
        return await requests.run({ ...state, sessionId }, () =>
          db.transaction((tx) =>
            openMedia(db, context(tx, actor), input, signal, entries),
          ),
        );
      } catch (error) {
        closed.abort();
        // Do not forward upstream error text or metadata to the client.
        if (error instanceof GithubError)
          throw new GithubError(error.upstreamStatus);
        if (error instanceof ZodError)
          throw new CommandError(
            "invalid_media_response",
            "GitHub returned invalid file metadata.",
            502,
          );
        throw error;
      }
    },
  );
}
