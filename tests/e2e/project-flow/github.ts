import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
  createHash,
  generateKeyPairSync,
  randomUUID,
  verify,
} from "node:crypto";
import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { promisify } from "node:util";
import type { MergeMethod } from "@work-system/protocol/projects";
import { git } from "../../../apps/local/src/projects.ts";
import {
  baseBranch,
  type createRepository,
  repositoryName,
} from "./repository.ts";

type Repository = Awaited<ReturnType<typeof createRepository>>;
const actors = ["author", "reviewer", "third"] as const;
export type GithubActor = (typeof actors)[number];

const organization = "project-flow";
const appId = "701";
const installationId = "702";
const path = `/repos/${repositoryName}`;
const pulls = `${path}/pulls`;

/** Reads a blob as bytes, so binary files reach the client unchanged. */
async function blobBytes(bare: string, sha: string) {
  const { stdout } = await promisify(execFile)(
    "git",
    ["cat-file", "blob", sha],
    {
      cwd: bare,
      encoding: "buffer",
      maxBuffer: 1 << 28,
    },
  );
  return stdout;
}

async function json(
  request: IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert(value && typeof value === "object" && !Array.isArray(value));
  return Object.fromEntries(Object.entries(value));
}

interface RecordedChange {
  actor: GithubActor | "app";
  action:
    | "branch"
    | "create"
    | "ready"
    | "close"
    | "reopen"
    | "edit"
    | "review"
    | "merge";
  input: Record<string, unknown>;
}

function send(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function string(value: unknown): string {
  assert(typeof value === "string" && value.length > 0);
  return value;
}

export async function startGithub(repository: Repository) {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const clientId = randomUUID();
  const clientSecret = randomUUID();
  const installationToken = randomUUID();
  const identities = {
    author: { id: 711, login: "flow-author", token: randomUUID() },
    reviewer: { id: 712, login: "flow-reviewer", token: randomUUID() },
    third: { id: 713, login: "flow-third", token: randomUUID() },
  };
  const invitationId = 710;
  let reviewerAccess: "none" | "invited" | "write" = "none";
  const installationRepositories = [{ id: 703, full_name: repositoryName }];
  let installationRepositoriesStatus = 200;
  const collaboratorResponses = {
    author: 200,
    reviewer: 200,
    acceptInvitation: 204,
  };
  const oauth = new Map<string, { actor: GithubActor; challenge: string }>();
  const changes: RecordedChange[] = [];
  const methods = new Set<MergeMethod>(["squash"]);
  const branchCleanup = {
    automatic: false,
    defaultBranch: baseBranch,
    protected: false,
    headRepositoryId: 703,
    reject: false,
    attempts: 0,
    beforeDelete: undefined as (() => Promise<void>) | undefined,
  };
  async function fileChanges(range: string) {
    const rawDiff = await git(
      repository.bare,
      "diff",
      "--name-status",
      "-M",
      "-z",
      range,
      "--",
    );
    const columns = rawDiff.split("\0");
    const files = [];
    for (let i = 0; columns[i]; ) {
      const code = columns[i++],
        first = columns[i++];
      if (code?.startsWith("R"))
        files.push({
          status: "renamed",
          previous_filename: first,
          filename: columns[i++],
        });
      else
        files.push({
          status:
            code === "A" ? "added" : code === "D" ? "removed" : "modified",
          filename: first,
        });
    }
    return files.sort((a, b) =>
      (a.filename ?? "").localeCompare(b.filename ?? ""),
    );
  }
  const treeSync = { comparisons: 0, failNext: false };
  let failNextMerge: boolean | number = false;
  let failMergedCompare = false;
  let failNextPullRead = false;
  let pullReadUnavailable = false;
  let failNextMergeBase = false;
  let mergeBaseReads = 0;
  let afterNextFileRead: (() => void) | undefined;
  // Base and head of a PR when it was merged or closed. The server reads its
  // merge base once afterwards (03 PT-07).
  const finalPairs = new Set<string>();
  let mergeCalls = 0;
  let beforeMerge: (() => Promise<void>) | undefined;
  const failures: string[] = [];
  const issueCommentPull = new Map<number, number>();
  const discussions = {
    issueComments: [] as {
      id: number;
      user: { id: number; login: string; avatar_url?: string };
      body: string;
      created_at: string;
      updated_at: string;
    }[],
    failPage: 0,
    omitId: 0,
    failInlinePage: 0,
    loseReviewResponse: false,
    loseReplyResponse: false,
    commentUpdates: new Map<number, string>(),
    deletedRoots: new Map<
      number,
      {
        reviewId: number;
        path: string;
        side: string;
        original_line: number;
        original_commit_id: string;
        diff_hunk: string;
      }
    >(),
  };
  const externalRequests = {
    users: [] as { id: number; login: string; avatar_url: string }[],
    teams: [] as { id: number; name: string; slug: string; node_id: string }[],
    avatar: "https://avatars.example.test/team/mobile",
    changedAt: undefined as string | undefined,
    history: [] as {
      event: string;
      created_at: string;
      actor: { id: number; login: string };
      requested_team?: { slug: string };
      requested_reviewer?: { login: string };
    }[],
  };
  type Check =
    | {
        __typename: "CheckRun";
        isRequired: boolean;
        status: string;
        conclusion: string | null;
      }
    | { __typename: "StatusContext"; isRequired: boolean; state: string };
  const protection = {
    mergeStateStatus: "CLEAN",
    reviewDecision: null as string | null,
    pages: [[]] as Check[][],
    canWrite: { author: true, reviewer: true, third: true },
    installed: true,
  };
  const inline: {
    id: number;
    node_id: string;
    body: string;
    path: string;
    side: string;
    original_line: number;
    original_commit_id: string;
    diff_hunk: string;
    reviewId: number;
    line: number | null;
    user: { id: number };
  }[] = [];
  const replies: {
    id: number;
    body: string;
    in_reply_to_id: number;
    user: { id: number };
  }[] = [];
  let nextInlineId = 801;
  function recordInline(
    reviewId: number,
    actor: GithubActor,
    sha: string,
    item: Record<string, unknown>,
    hunk: string,
  ) {
    assert(typeof item.line === "number");
    const id = nextInlineId++;
    const row = {
      id,
      node_id: `inline-${id}`,
      user: { id: identities[actor].id },
      body: string(item.body),
      path: string(item.path),
      side: string(item.side),
      original_line: item.line,
      original_commit_id: sha,
      diff_hunk: hunk,
      reviewId,
      line: item.line as number | null,
    };
    inline.push(row);
    return row;
  }
  const reviews: {
    id: number;
    body: string;
    state:
      | "CHANGES_REQUESTED"
      | "APPROVED"
      | "COMMENTED"
      | "PENDING"
      | "DISMISSED";
    submitted_at?: string;
    commit_id?: string;
    user: { id: number; login: string; avatar_url?: string };
  }[] = [];
  let nextReviewId = 721;
  const reviewPull = new Map<number, number>();
  const inlinePull = new Map<number, number>();
  const replyPull = new Map<number, number>();
  const createdAt = new Date().toISOString();
  const discovery = {
    pages: [] as number[],
    details: [] as number[],
    failCreateResponse: false,
    failPage: 0,
    beforePage: undefined as (() => Promise<void>) | undefined,
  };
  interface RemotePull {
    number: number;
    node_id: string;
    author: GithubActor;
    title: string;
    body: string;
    head: { sha: string; ref: string };
    base: { ref: string; sha: string };
    draft: boolean;
    state: "open" | "closed";
    merged: boolean;
    mergedBy?: GithubActor;
    changed_files: number;
    additions: number;
    deletions: number;
    created_at: string;
    updated_at: string;
    requestedReviewers: Set<string>;
  }
  const remotes = new Map<number, RemotePull>();
  let nextPullNumber = 1;

  function allocatePullNumber() {
    while (remotes.has(nextPullNumber) || external.has(nextPullNumber)) {
      nextPullNumber++;
    }
    return nextPullNumber++;
  }

  async function syncPullRef(number: number, sha: string) {
    const exists = await git(
      repository.bare,
      "cat-file",
      "-e",
      `${sha}^{commit}`,
    ).then(
      () => true,
      () => false,
    );
    if (exists) {
      await git(repository.bare, "update-ref", `refs/pull/${number}/head`, sha);
    }
  }

  async function syncBaseSha(pr: RemotePull) {
    if (pr.state !== "open") return;
    const current = await repository.ref(pr.base.ref).catch(() => undefined);
    if (current) pr.base.sha = current;
  }

  async function mergeBaseSha(baseSha: string, headSha: string) {
    return (await git(repository.bare, "merge-base", baseSha, headSha)).trim();
  }

  async function createPull(
    actor: GithubActor,
    input: {
      title: string;
      body: string;
      branch: string;
      base: string;
      draft: boolean;
    },
  ) {
    const sha = await repository.ref(input.branch);
    const baseSha = await repository.ref(input.base);
    const mergeBase = await mergeBaseSha(baseSha, sha);
    const files = await repository.changedFiles(mergeBase, sha);
    const number = allocatePullNumber();
    const now = new Date().toISOString();
    const pr: RemotePull = {
      number,
      node_id: `fixture-pull-${number}`,
      author: actor,
      title: input.title,
      body: input.body,
      head: { sha, ref: input.branch },
      base: { ref: input.base, sha: baseSha },
      draft: input.draft,
      state: "open",
      merged: false,
      changed_files: files.length,
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
      created_at: now,
      updated_at: now,
      requestedReviewers: new Set<string>(),
    };
    remotes.set(number, pr);
    await syncPullRef(number, sha);
    return pr;
  }

  function pullIdentity(pr: RemotePull) {
    const isFirst = pr.number === 1;
    const author = identities[pr.author];
    return {
      title: pr.title,
      body: pr.body,
      draft: pr.draft,
      state: pr.state,
      merged: pr.merged,
      changed_files: pr.changed_files,
      additions: pr.additions,
      deletions: pr.deletions,
      created_at: pr.created_at,
      updated_at: isFirst
        ? (externalRequests.changedAt ?? pr.updated_at)
        : pr.updated_at,
      requested_reviewers: [
        ...[...pr.requestedReviewers].map((login) => {
          const who = Object.values(identities).find((v) => v.login === login);
          assert(who);
          return { login, id: who.id };
        }),
        ...(isFirst ? externalRequests.users : []),
      ],
      requested_teams: isFirst ? externalRequests.teams : [],
      number: pr.number,
      node_id: pr.node_id,
      html_url: `https://github.com/${repositoryName}/pull/${pr.number}`,
      head: {
        ...pr.head,
        repo: { id: branchCleanup.headRepositoryId, full_name: repositoryName },
      },
      base: { ...pr.base, repo: { id: 703, full_name: repositoryName } },
      user: { id: author.id, login: author.login },
    };
  }

  async function externalDetail(
    n: number,
    branch: string,
    choices: {
      actor?: GithubActor | "outside";
      base?: string;
      headRepoId?: number;
      baseRepoId?: number;
      state?: "open" | "closed" | "merged";
      draft?: boolean;
      body?: string;
      updatedAt?: string;
      sha?: string;
    } = {},
  ) {
    const sha = choices.sha ?? (await repository.ref(branch)),
      baseSha = await repository.ref(baseBranch);
    const author =
      choices.actor === "outside"
        ? { id: 99901, login: "external-bot" }
        : identities[choices.actor ?? "reviewer"];
    const user = {
      id: author.id,
      login: author.login,
      avatar_url: "https://avatars.example.test/" + author.id,
    };
    const at = choices.updatedAt ?? new Date().toISOString();
    return {
      number: n,
      node_id: "fixture-pull-" + n,
      html_url: `https://github.com/${repositoryName}/pull/${n}`,
      user,
      created_at: at,
      updated_at: at,
      title: "External pull " + n,
      body: choices.body ?? "Opened on GitHub " + n,
      state:
        choices.state === "closed" || choices.state === "merged"
          ? "closed"
          : "open",
      draft: choices.draft ?? false,
      merged: choices.state === "merged",
      merged_by: choices.state === "merged" ? user : null,
      head: {
        ref: branch,
        sha,
        repo: { id: choices.headRepoId ?? 703, full_name: repositoryName },
      },
      base: {
        ref: choices.base ?? baseBranch,
        sha: baseSha,
        repo: { id: choices.baseRepoId ?? 703, full_name: repositoryName },
      },
      requested_reviewers: [],
      mergeable_state: "clean",
      changed_files: 1,
      commits: 1,
      additions: 1,
      deletions: 0,
    };
  }
  const external = new Map<
    number,
    Awaited<ReturnType<typeof externalDetail>>
  >();
  async function openOnGithub(
    n: number,
    branch: string,
    options?: Parameters<typeof externalDetail>[2],
  ) {
    assert(!remotes.has(n));
    const item = await externalDetail(n, branch, options);
    external.set(n, item);
    await syncPullRef(n, item.head.sha);
  }

  function requireAppJwt(bearer: string | undefined) {
    const parts = bearer?.split(".") ?? [];
    const [header, payload, signature] = parts;
    assert(
      parts.length === 3 && header && payload && signature,
      "Expected a GitHub App JWT",
    );
    assert(
      verify(
        "RSA-SHA256",
        Buffer.from(`${header}.${payload}`),
        keys.publicKey,
        Buffer.from(signature, "base64url"),
      ),
    );
    const claims: unknown = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    assert(claims && typeof claims === "object" && "iss" in claims);
    assert.equal(String(claims.iss), appId);
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const route = `${request.method ?? "GET"} ${url.pathname}`;
    const bearer = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    const actor =
      bearer === installationToken
        ? "app"
        : actors.find((name) => identities[name].token === bearer);

    const issuePath = url.pathname.slice((path + "/issues/").length);
    if (
      request.method === "POST" &&
      url.pathname.startsWith(path + "/issues/") &&
      /^\d+\/comments$/.test(issuePath)
    ) {
      const number = Number(issuePath.split("/")[0]);
      if (!remotes.has(number)) return send(response, 404, {});
      assert(actor && actor !== "app");
      const { body } = await json(request);
      const now = new Date().toISOString();
      const comment = {
        id: 80000 + discussions.issueComments.length,
        body: string(body),
        user: { id: identities[actor].id, login: identities[actor].login },
        created_at: now,
        updated_at: now,
      };
      issueCommentPull.set(comment.id, number);
      discussions.issueComments.push(comment);
      return send(response, 201, comment);
    }
    if (
      request.method === "GET" &&
      url.pathname.startsWith(path + "/issues/")
    ) {
      if (/^\d+\/comments$/.test(issuePath)) {
        assert.equal(actor, "app");
        const page = Number(url.searchParams.get("page") ?? 1);
        if (page === discussions.failPage) return send(response, 503, {});
        const size = Number(url.searchParams.get("per_page") ?? 30);
        const number = Number(issuePath.split("/")[0]);
        const rows = discussions.issueComments.filter(
          row => (issueCommentPull.get(row.id) ?? 1) === number && row.id !== discussions.omitId,
        );
        return send(response, 200, rows.slice((page - 1) * size, page * size));
      }
      if (/^comments\/\d+$/.test(issuePath)) {
        assert.equal(actor, "app");
        const row = discussions.issueComments.find(
          (row) => row.id === Number(issuePath.split("/")[1]),
        );
        return send(response, row ? 200 : 404, row ?? {});
      }
    }
    if (
      request.method === "GET" &&
      url.pathname.startsWith(pulls + "/comments/")
    ) {
      assert.equal(actor, "app");
      const id = Number(url.pathname.split("/").at(-1));
      const row = [...inline, ...replies].find((c) => c.id === id);
      return send(response, row ? 200 : 404, row ?? {});
    }
    if (request.method === "GET" && url.pathname.startsWith(pulls + "/")) {
      const [number, resource] = url.pathname
        .slice(pulls.length + 1)
        .split("/");
      if (
        external.has(Number(number)) &&
        (resource === "reviews" || resource === "comments")
      )
        return send(response, 200, []);
    }
    const pullSubpath = url.pathname.startsWith(`${pulls}/`)
      ? /^(\d+)\/(.*)$/.exec(url.pathname.slice(pulls.length + 1))
      : null;
    if (pullSubpath?.[1] && pullSubpath[2]?.startsWith("reviews/")) {
      const number = Number(pullSubpath[1]);
      assert(remotes.has(number));
      const [id, action] = pullSubpath[2].slice("reviews/".length).split("/");
      const review = reviews.find(
        (r) => r.id === Number(id) && (reviewPull.get(r.id) ?? 1) === number,
      );
      assert(review);
      assert(
        (actor === "app" &&
          action === "comments" &&
          request.method === "GET" &&
          review.state !== "PENDING") ||
          (actor && actor !== "app" && review.user.id === identities[actor].id),
      );
      if (action === "comments" && request.method === "GET")
        return send(
          response,
          200,
          inline.filter((c) => c.reviewId === review.id),
        );
      assert(actor && actor !== "app");
      assert.equal(review.state, "PENDING");
      if (action === "events" && request.method === "POST") {
        const input = await json(request);
        review.state =
          input.event === "APPROVE"
            ? "APPROVED"
            : input.event === "COMMENT"
              ? "COMMENTED"
              : "CHANGES_REQUESTED";
        changes.push({ action: "review", actor, input });
        return send(response, 200, review);
      }
      assert.equal(request.method, "DELETE");
      reviews.splice(reviews.indexOf(review), 1);
      for (let i = inline.length - 1; i >= 0; i--)
        if (inline[i]?.reviewId === review.id) inline.splice(i, 1);
      return send(response, 200, review);
    }
    if (
      pullSubpath?.[1] &&
      pullSubpath[2]?.startsWith("comments/") &&
      pullSubpath[2].endsWith("/replies")
    ) {
      const number = Number(pullSubpath[1]);
      assert(remotes.has(number));
      assert(actor && actor !== "app");
      const id = Number(url.pathname.split("/").at(-2));
      assert(
        inline.some(
          (row) => row.id === id && (inlinePull.get(row.id) ?? 1) === number,
        ),
      );
      const row = {
        id: nextInlineId++,
        in_reply_to_id: id,
        user: { id: identities[actor].id },
        body: string((await json(request)).body),
      };
      replies.push(row);
      replyPull.set(row.id, number);
      if (discussions.loseReplyResponse) {
        discussions.loseReplyResponse = false;
        return send(response, 502, {});
      }
      return send(response, 201, row);
    }
    if (/^GET \/user\/\d+$/.test(route)) {
      assert.equal(actor, "app");
      const account = Object.values(identities).find(
        ({ id }) => route === `GET /user/${id}`,
      );
      return account
        ? send(response, 200, { id: account.id, login: account.login })
        : send(response, 404, { message: "Not Found" });
    }
    switch (route) {
      case `GET /app/installations/${installationId}`:
        requireAppJwt(bearer);
        return send(response, 200, {
          app_id: Number(appId),
          account: { login: organization, type: "Organization" },
        });
      case `POST /app/installations/${installationId}/access_tokens`:
        requireAppJwt(bearer);
        return send(response, 201, { token: installationToken });
      case "GET /installation/repositories": {
        assert.equal(actor, "app");
        if (installationRepositoriesStatus !== 200)
          return send(response, installationRepositoriesStatus, {});
        const size = Number(url.searchParams.get("per_page") ?? 30);
        const offset = (Number(url.searchParams.get("page") ?? 1) - 1) * size;
        return send(response, 200, {
          total_count: installationRepositories.length,
          repositories: installationRepositories.slice(offset, offset + size),
        });
      }
      case `GET /user/installations/${installationId}/repositories`:
        assert(actor && actor !== "app");
        return send(response, 200, {
          total_count: 1,
          repositories: [
            {
              full_name: repositoryName,
              permissions: { admin: actor === "author" },
            },
          ],
        });
      case "POST /login/oauth/access_token": {
        assert.equal(bearer, undefined);
        const input = await json(request);
        const code = string(input.code);
        const exchange = oauth.get(code);
        assert(exchange, "Expected a single-use fixture OAuth code");
        oauth.delete(code);
        assert.equal(input.client_id, clientId);
        assert.equal(input.client_secret, clientSecret);
        assert.equal(
          createHash("sha256")
            .update(string(input.code_verifier))
            .digest("base64url"),
          exchange.challenge,
        );
        return send(response, 200, {
          access_token: identities[exchange.actor].token,
          expires_in: 28_800,
        });
      }
      case "GET /user": {
        assert(actor && actor !== "app");
        const { id, login } = identities[actor];
        return send(response, 200, { id, login });
      }
      case `GET ${path}`:
        if (actor === "app" && !protection.installed)
          return send(response, 404, { message: "Not Found" });
        assert(actor === "app" || actor === "author" || actor === "third");
        return send(response, 200, {
          id: 703,
          node_id: "fixture-repository-703",
          full_name: repositoryName,
          delete_branch_on_merge: branchCleanup.automatic,
          default_branch: branchCleanup.defaultBranch,
          permissions: { admin: actor !== "third" },
          allow_squash_merge: methods.has("squash"),
          allow_merge_commit: methods.has("merge"),
          allow_rebase_merge: methods.has("rebase"),
        });
      case `GET ${path}/collaborators/flow-author/permission`:
        assert.equal(actor, "app");
        if (collaboratorResponses.author !== 200)
          return send(response, collaboratorResponses.author, {
            message: "Unavailable",
          });
        return send(response, 200, { permission: "admin" });
      case `GET ${path}/collaborators/flow-third/permission`:
        assert.equal(actor, "app");
        return send(response, 200, {
          permission: protection.canWrite.third ? "write" : "read",
        });
      case `GET ${path}/collaborators/flow-reviewer/permission`:
        assert.equal(actor, "app");
        if (collaboratorResponses.reviewer !== 200)
          return send(response, collaboratorResponses.reviewer, {
            message: "Unavailable",
          });
        return send(response, 200, {
          permission: reviewerAccess === "write" ? "write" : "none",
        });
      case `GET ${path}/invitations`:
        assert.equal(actor, "app");
        return send(
          response,
          200,
          reviewerAccess === "invited"
            ? [
                {
                  id: invitationId,
                  invitee: { login: identities.reviewer.login },
                },
              ]
            : [],
        );
      case `DELETE ${path}/collaborators/flow-reviewer`:
        assert.equal(actor, "app");
        assert.equal(reviewerAccess, "write");
        reviewerAccess = "none";
        response.writeHead(204).end();
        return;
      case `PUT ${path}/collaborators/flow-reviewer`:
        assert.equal(actor, "app");
        assert.equal(reviewerAccess, "none");
        assert.equal((await json(request)).permission, "push");
        reviewerAccess = "invited";
        return send(response, 201, { id: invitationId });
      case `PATCH /user/repository_invitations/${invitationId}`:
        assert.equal(actor, "reviewer");
        assert.equal(reviewerAccess, "invited");
        if (collaboratorResponses.acceptInvitation !== 204)
          return send(response, collaboratorResponses.acceptInvitation, {
            message: "Invitation acceptance unavailable",
          });
        reviewerAccess = "write";
        response.writeHead(204).end();
        return;
      case `POST ${path}/git/refs`: {
        assert.equal(actor, "app");
        const input = await json(request);
        const ref = string(input.ref);
        assert(
          ref.startsWith("refs/heads/") &&
            ref !== `refs/heads/${branchCleanup.defaultBranch}`,
        );
        assert.equal(
          input.sha,
          await repository.ref(branchCleanup.defaultBranch),
        );
        await git(repository.bare, "update-ref", ref, string(input.sha));
        changes.push({ action: "branch", actor, input });
        return send(response, 201, { ref });
      }
      case `GET ${pulls}`: {
        for (const pr of remotes.values()) await syncBaseSha(pr);
        if (actor === "app") {
          assert.equal(url.searchParams.get("state"), "all");
          assert.equal(url.searchParams.get("sort"), "updated");
          assert.equal(url.searchParams.get("direction"), "desc");
          assert.equal(url.searchParams.get("per_page"), "100");
          const page = Number(url.searchParams.get("page"));
          discovery.pages.push(page);
          const before = discovery.beforePage;
          discovery.beforePage = undefined;
          if (before) await before();
          if (discovery.failPage === page) {
            discovery.failPage = 0;
            return send(response, 503, {
              message: "Listing temporarily unavailable",
            });
          }
          const rows = [
            ...external.values(),
            ...[...remotes.values()].map((pr) => pullIdentity(pr)),
          ].sort(
            (a, b) =>
              Date.parse(b.updated_at) - Date.parse(a.updated_at) ||
              b.number - a.number,
          );
          return send(response, 200, rows.slice((page - 1) * 100, page * 100));
        }
        assert(actor);
        const state = url.searchParams.get("state"),
          head = url.searchParams.get("head"),
          base = url.searchParams.get("base");
        assert(state === "open" || state === "all");
        const page = Number(url.searchParams.get("page") ?? 1);
        const size = Number(url.searchParams.get("per_page") ?? 30);
        const matched = [...remotes.values()]
          .filter(
            (pr) =>
              (state === "all" || state === pr.state) &&
              (!base || base === pr.base.ref) &&
              (!head || head === `${organization}:${pr.head.ref}`),
          )
          .map((pr) => pullIdentity(pr));
        return send(
          response,
          200,
          matched.slice((page - 1) * size, page * size),
        );
      }
      case `POST ${pulls}`: {
        assert(actor && actor !== "app");
        const input = await json(request);
        assert(input.draft === undefined || typeof input.draft === "boolean");
        const pr = await createPull(actor, {
          title: string(input.title),
          body: typeof input.body === "string" ? input.body : "",
          branch: string(input.head),
          base: string(input.base),
          draft: input.draft ?? false,
        });
        changes.push({ action: "create", actor, input });
        if (discovery.failCreateResponse) {
          discovery.failCreateResponse = false;
          return send(response, 502, { message: "Lost create response" });
        }
        return send(response, 201, { ...pullIdentity(pr), number: pr.number });
      }
      case "POST /graphql": {
        const input = await json(request);
        if (string(input.query).includes("query RequestedTeamAvatars")) {
          assert.deepEqual(input.variables, {
            ids: externalRequests.teams.map((t) => t.node_id),
          });
          return send(response, 200, {
            data: {
              nodes: externalRequests.teams.map((t) => ({
                id: t.node_id,
                avatarUrl: externalRequests.avatar,
              })),
            },
          });
        }
        if (string(input.query).includes("query ProjectRepositoryAccess")) {
          assert.equal(actor, "app");
          const third =
            typeof input.variables === "object" &&
            input.variables !== null &&
            "login" in input.variables &&
            input.variables.login === identities.third.login;
          const login = third
            ? identities.third.login
            : identities.reviewer.login;
          assert.deepEqual(input.variables, {
            owner: organization,
            name: "fixture",
            login,
            after: null,
          });
          const edges = (
            third
              ? protection.canWrite.third
              : reviewerAccess === "write"
          )
            ? [
                {
                  node: { login },
                  permissionSources: [
                    {
                      source: { __typename: "Repository" },
                      permission: "WRITE",
                    },
                  ],
                },
              ]
            : [];
          return send(response, 200, {
            data: {
              repository: {
                collaborators: {
                  edges,
                  pageInfo: { hasNextPage: false, endCursor: null },
                },
              },
            },
          });
        }
        if (string(input.query).includes("mutation DeleteMergedIssueBranch")) {
          assert.equal(actor, "app");
          const vars = input.variables;
          assert(
            vars &&
              typeof vars === "object" &&
              "input" in vars &&
              vars.input &&
              typeof vars.input === "object" &&
              "refUpdates" in vars.input &&
              Array.isArray(vars.input.refUpdates) &&
              vars.input.refUpdates.length === 1,
          );
          const update: unknown = vars.input.refUpdates[0];
          assert(
            update &&
              typeof update === "object" &&
              "name" in update &&
              "beforeOid" in update,
          );
          const pr = [...remotes.values(), ...external.values()].find(
            (candidate) =>
              candidate.merged &&
              `refs/heads/${candidate.head.ref}` === update.name &&
              candidate.head.sha === update.beforeOid,
          );
          if (!pr)
            return send(response, 200, {
              data: null,
              errors: [{ message: "No merged pull matches the expected ref." }],
            });
          const ref = `refs/heads/${pr.head.ref}`;
          assert.deepEqual(input.variables, {
            input: {
              repositoryId: "fixture-repository-703",
              refUpdates: [
                {
                  name: ref,
                  beforeOid: pr.head.sha,
                  afterOid: "0".repeat(40),
                },
              ],
            },
          });
          branchCleanup.attempts++;
          await branchCleanup.beforeDelete?.();
          if (
            branchCleanup.reject ||
            branchCleanup.protected ||
            pr.head.ref === branchCleanup.defaultBranch
          )
            return send(response, 200, {
              data: null,
              errors: [{ message: "Branch deletion is blocked" }],
            });
          try {
            await git(repository.bare, "update-ref", "-d", ref, pr.head.sha);
          } catch {
            return send(response, 200, {
              data: null,
              errors: [{ message: "The ref changed" }],
            });
          }
          return send(response, 200, {
            data: { updateRefs: { clientMutationId: null } },
          });
        }
        if (string(input.query).includes("query InlineReviewPositions")) {
          assert(actor === "app" && remotes.size > 0);
          const variables = input.variables;
          assert(
            variables &&
              typeof variables === "object" &&
              "ids" in variables &&
              Array.isArray(variables.ids),
          );
          return send(response, 200, {
            data: {
              nodes: variables.ids.map((id) => {
                const row = inline.find((c) => c.node_id === id);
                if (!row) return null;
                const pr = remotes.get(inlinePull.get(row.id) ?? 1);
                assert(pr);
                return {
                  id: row.node_id,
                  outdated: row.line === null,
                  line: row.line,
                  path: row.path,
                  pullRequest: { id: pr.node_id, headRefOid: pr.head.sha },
                };
              }),
            },
          });
        }
        if (string(input.query).includes("query CompletionChecks")) {
          assert(actor !== undefined);
          if (actor === "app" && !protection.installed)
            return send(response, 404, { message: "Not Found" });
          const args = input.variables;
          assert(
            args &&
              typeof args === "object" &&
              "pull" in args &&
              "after" in args,
          );
          const createdPr = [...remotes.values()].find(
            (pr) => pr.node_id === args.pull,
          );
          if (actor !== "app") assert(createdPr);
          const other = [...external.values()].find(
            (pr) => pr.node_id === args.pull && pr.base.repo.id === 703,
          );
          const candidate = createdPr ?? other;
          assert(candidate, "Expected a PR in the fixture repository");
          const index = Number(args.after ?? 0);
          const pages = other ? [[]] : protection.pages;
          const next = index + 1 < pages.length;
          return send(response, 200, {
            data: {
              node: {
                headRefOid: candidate.head.sha,
                mergeStateStatus:
                  other?.mergeable_state.toUpperCase() ??
                  protection.mergeStateStatus,
                reviewDecision: other ? null : protection.reviewDecision,
                repository: {
                  viewerPermission:
                    actor === "app"
                      ? null
                      : protection.canWrite[actor]
                        ? "WRITE"
                        : "READ",
                },
                statusCheckRollup: {
                  contexts: {
                    nodes: pages[index],
                    pageInfo: {
                      hasNextPage: next,
                      endCursor: next ? String(index + 1) : null,
                    },
                  },
                },
              },
            },
          });
        }
        assert(actor && actor !== "app");
        if (string(input.query).includes("mutation OriginalReviewComment")) {
          const variables = input.variables;
          assert(
            variables &&
              typeof variables === "object" &&
              "input" in variables &&
              variables.input &&
              typeof variables.input === "object",
          );
          const item = Object.fromEntries(Object.entries(variables.input));
          const pending = reviews.find(
            (r) =>
              r.state === "PENDING" &&
              `review-${r.id}` === item.pullRequestReviewId &&
              r.user.id === identities[actor].id,
          );
          assert(pending);
          const pr = remotes.get(reviewPull.get(pending.id) ?? 1);
          assert(pr && item.commitOID !== pr.head.sha);
          const mergeBase = await mergeBaseSha(
            pr.base.sha,
            string(item.commitOID),
          );
          const files = await repository.changedFiles(
            mergeBase,
            string(item.commitOID),
          );
          const patch = files.find((f) => f.filename === item.path)?.patch;
          // This fixture replaces one line. The added line is position 2.
          if (item.position !== 2 || !patch?.includes("+Ready for review."))
            return send(response, 200, {
              errors: [{ message: "Position is outside the original diff" }],
            });
          const row = recordInline(
            pending.id,
            actor,
            string(item.commitOID),
            { ...item, line: 1, side: "RIGHT" },
            patch,
          );
          inlinePull.set(row.id, pr.number);
          row.line = null;
          return send(response, 200, {
            data: {
              addPullRequestReviewComment: { comment: { id: row.node_id } },
            },
          });
        }
        const vars = input.variables;
        assert(
          vars &&
            typeof vars === "object" &&
            "id" in vars &&
            typeof vars.id === "string",
        );
        const pr = [...remotes.values()].find(
          (candidate) => candidate.node_id === vars.id,
        );
        assert(pr);
        if (string(input.query).includes("convertPullRequestToDraft")) {
          assert(!pr.draft);
          pr.draft = true;
          pr.updated_at = new Date().toISOString();
          return send(response, 200, {
            data: {
              convertPullRequestToDraft: { pullRequest: { id: pr.node_id } },
            },
          });
        }
        assert(pr.draft);
        assert.match(string(input.query), /markPullRequestReadyForReview/);
        assert.deepEqual(input.variables, { id: pr.node_id });
        pr.draft = false;
        pr.updated_at = new Date().toISOString();
        changes.push({ action: "ready", actor, input });
        return send(response, 200, {
          data: {
            markPullRequestReadyForReview: { pullRequest: { id: pr.node_id } },
          },
        });
      }
    }

    const pullRoute = url.pathname.startsWith(`${pulls}/`)
      ? /^(\d+)(?:\/(files|comments|reviews|requested_reviewers|merge))?$/.exec(
          url.pathname.slice(pulls.length + 1),
        )
      : null;
    if (pullRoute?.[1]) {
      const number = Number(pullRoute[1]);
      const resource = pullRoute[2];
      const pr = remotes.get(number);
      if (!resource && request.method === "PATCH") {
        assert(actor && actor !== "app");
        assert(pr && !pr.merged);
        const input = await json(request);
        // 03 PR-12: an edited PR description is sent alone, without a state.
        if (typeof input.body === "string" && input.state === undefined) {
          pr.body = input.body;
          pr.updated_at = new Date().toISOString();
          changes.push({ action: "edit", actor, input });
          return send(response, 200, pullIdentity(pr));
        }
        const state = input.state;
        assert(state === "closed" || state === "open");
        if (state === "closed")
          finalPairs.add(`${pr.base.sha}...${pr.head.sha}`);
        pr.state = state;
        pr.updated_at = new Date().toISOString();
        changes.push({
          action: state === "closed" ? "close" : "reopen",
          actor,
          input,
        });
        return send(response, 200, pullIdentity(pr));
      }
      if (!resource && request.method === "GET") {
        if (pullReadUnavailable || failNextPullRead) {
          failNextPullRead = false;
          return send(response, 503, { message: "Service unavailable" });
        }
        if (pr) {
          assert(actor);
          await syncBaseSha(pr);
          return send(response, 200, {
            ...pullIdentity(pr),
            commits: Number(
              await git(
                repository.bare,
                "rev-list",
                "--count",
                `${pr.base.sha}..${pr.head.sha}`,
              ),
            ),
            merged_by: pr.mergedBy
              ? {
                  id: identities[pr.mergedBy].id,
                  login: identities[pr.mergedBy].login,
                }
              : null,
            mergeable_state: pr.draft
              ? "blocked"
              : protection.mergeStateStatus.toLowerCase(),
          });
        }
        const item = external.get(number);
        if (item) {
          assert(actor !== undefined);
          discovery.details.push(number);
          return send(response, 200, item);
        }
      }
      if (resource === "files" && request.method === "GET") {
        assert.equal(actor, "app");
        const target = pr ?? external.get(number);
        assert(target);
        if (pr) await syncBaseSha(pr);
        const mergeBase = await mergeBaseSha(target.base.sha, target.head.sha);
        const all = await repository.changedFiles(mergeBase, target.head.sha);
        const afterRead = afterNextFileRead;
        afterNextFileRead = undefined;
        afterRead?.();
        const perPage = Number(url.searchParams.get("per_page") ?? 100);
        const page = Number(url.searchParams.get("page") ?? 1);
        return send(
          response,
          200,
          all.slice((page - 1) * perPage, page * perPage),
        );
      }
      if (resource === "comments" && request.method === "GET") {
        assert(actor && pr);
        const profile = (id: number) => {
          const user = Object.values(identities).find((who) => who.id === id);
          return user
            ? { id, login: user.login }
            : {
                id,
                login: "external-bot",
                avatar_url: "https://avatars.example.test/bot",
              };
        };
        const pullInline = inline.filter(
          (c) => (inlinePull.get(c.id) ?? 1) === number,
        );
        const pullReplies = replies.filter(
          (c) => (replyPull.get(c.id) ?? 1) === number,
        );
        const rows = [
          ...pullInline.map((c) => ({
            ...c,
            pull_request_review_id: c.reviewId,
            user: profile(c.user.id),
            created_at: createdAt,
            updated_at: discussions.commentUpdates.get(c.id) ?? createdAt,
          })),
          ...pullReplies.map((c) => {
            const parent =
              pullInline.find((i) => i.id === c.in_reply_to_id) ??
              discussions.deletedRoots.get(c.in_reply_to_id);
            assert(parent);
            return {
              ...parent,
              ...c,
              node_id: `reply-${c.id}`,
              pull_request_review_id: parent.reviewId,
              user: profile(c.user.id),
              created_at: createdAt,
              updated_at: discussions.commentUpdates.get(c.id) ?? createdAt,
            };
          }),
        ];
        const page = Number(url.searchParams.get("page") ?? 1);
        const size = Number(url.searchParams.get("per_page") ?? 30);
        if (page === discussions.failInlinePage) return send(response, 503, {});
        return send(response, 200, rows.slice((page - 1) * size, page * size));
      }
      if (resource === "reviews" && request.method === "GET") {
        assert(actor && pr);
        const pullReviews = reviews.filter(
          (r) => (reviewPull.get(r.id) ?? 1) === number,
        );
        return send(
          response,
          200,
          pullReviews
            .slice(
              (Number(url.searchParams.get("page") ?? 1) - 1) * 100,
              Number(url.searchParams.get("page") ?? 1) * 100,
            )
            .map((r) => ({
              submitted_at: createdAt,
              commit_id: pr.head.sha,
              ...r,
              node_id: `review-${r.id}`,
            })),
        );
      }
      if (
        resource === "requested_reviewers" &&
        (request.method === "POST" || request.method === "DELETE")
      ) {
        assert(actor && actor !== "app");
        assert(pr);
        const { reviewers } = await json(request);
        assert(
          Array.isArray(reviewers) &&
            reviewers.every((login): login is string =>
              Object.values(identities).some((v) => v.login === login),
            ),
        );
        for (const login of reviewers) {
          if (request.method === "DELETE") pr.requestedReviewers.delete(login);
          else pr.requestedReviewers.add(login);
        }
        pr.updated_at = new Date().toISOString();
        return send(
          response,
          request.method === "DELETE" ? 200 : 201,
          pullIdentity(pr),
        );
      }
      if (resource === "reviews" && request.method === "POST") {
        assert(actor && actor !== "app");
        assert(pr);
        const input = await json(request);
        const comment = input.event === "COMMENT";
        if (input.event && !comment) {
          assert.notEqual(actor, pr.author);
          assert.equal(pr.state, "open");
          assert(
            input.event === "APPROVE" || input.event === "REQUEST_CHANGES",
          );
        }
        assert.equal(input.commit_id, pr.head.sha);
        const review: (typeof reviews)[number] = {
          id: nextReviewId++,
          body: string(input.body),
          submitted_at: new Date().toISOString(),
          commit_id: pr.head.sha,
          state: !input.event
            ? "PENDING"
            : comment
              ? "COMMENTED"
              : input.event === "APPROVE"
                ? "APPROVED"
                : "CHANGES_REQUESTED",
          user: { id: identities[actor].id, login: identities[actor].login },
        };
        const mergeBase = await mergeBaseSha(pr.base.sha, pr.head.sha);
        const files = await repository.changedFiles(mergeBase, pr.head.sha);
        assert(Array.isArray(input.comments));
        for (const c of input.comments) {
          const patch = files.find((f) => f.filename === c.path)?.patch;
          assert(patch);
          const row = recordInline(review.id, actor, pr.head.sha, c, patch);
          inlinePull.set(row.id, number);
        }
        reviews.push(review);
        reviewPull.set(review.id, number);
        if (discussions.loseReviewResponse) {
          discussions.loseReviewResponse = false;
          return send(response, 502, {});
        }
        if (!input.event)
          return send(response, 200, {
            ...review,
            node_id: `review-${review.id}`,
          });
        pr.requestedReviewers.delete(identities[actor].login);
        pr.updated_at = new Date().toISOString();
        changes.push({ action: "review", actor, input });
        return send(response, 201, review);
      }
      if (resource === "merge" && request.method === "PUT") {
        if (actor === "third" && !protection.canWrite.third)
          return send(response, 403, { message: "Write access required" });
        mergeCalls++;
        if (failNextMerge === true || failNextMerge === number) {
          failNextMerge = false;
          return send(response, 503, { message: "Service unavailable" });
        }
        assert(actor && actor !== "app");
        assert(pr && !pr.draft && !pr.merged);
        const input = await json(request);
        await beforeMerge?.();
        if (input.sha !== pr.head.sha)
          return send(response, 409, { message: "Head branch was modified." });
        const method = input.merge_method;
        assert(
          method === "squash" || method === "merge" || method === "rebase",
        );
        assert(methods.has(method));
        if (method !== "squash") assert.equal(input.commit_title, undefined);
        await syncBaseSha(pr);
        finalPairs.add(`${pr.base.sha}...${pr.head.sha}`);
        const sha = await repository.merge(
          pr.head.sha,
          method,
          method === "squash" ? string(input.commit_title) : undefined,
          pr.base.ref,
        );
        if (
          branchCleanup.automatic &&
          !branchCleanup.protected &&
          pr.head.ref !== branchCleanup.defaultBranch
        )
          await git(
            repository.bare,
            "update-ref",
            "-d",
            `refs/heads/${pr.head.ref}`,
            pr.head.sha,
          );
        pr.mergedBy = actor;
        pr.merged = true;
        pr.state = "closed";
        pr.updated_at = new Date().toISOString();
        changes.push({ action: "merge", actor, input });
        return send(response, 200, { merged: true, message: "Merged", sha });
      }
    }

    if (
      request.method === "GET" &&
      url.pathname.startsWith(`${path}/branches/`)
    ) {
      assert.equal(actor, "app");
      const name = decodeURIComponent(
        url.pathname.slice(`${path}/branches/`.length),
      );
      const sha = await repository.ref(name).catch(() => undefined);
      return sha
        ? send(response, 200, {
            name,
            protected:
              branchCleanup.protected || name === branchCleanup.defaultBranch,
            commit: { sha },
          })
        : send(response, 404, { message: "Branch not found" });
    }
    if (
      request.method === "GET" &&
      url.pathname.startsWith(`${path}/git/ref/heads/`)
    ) {
      assert(actor !== undefined);
      const branch = decodeURIComponent(
        url.pathname.slice(`${path}/git/ref/heads/`.length),
      );
      const sha = await repository.ref(branch).catch(() => undefined);
      return sha
        ? send(response, 200, { object: { type: "commit", sha } })
        : send(response, 404, {});
    }
    if (
      request.method === "GET" &&
      url.pathname.startsWith(`${path}/git/ref/pull/`)
    ) {
      assert(actor !== undefined);
      const match = /^(\d+)\/head$/.exec(
        url.pathname.slice(`${path}/git/ref/pull/`.length),
      );
      assert(match?.[1]);
      const number = Number(match[1]);
      const sha =
        (await git(
          repository.bare,
          "rev-parse",
          "--verify",
          `refs/pull/${number}/head`,
        )
          .then((output) => output.trim())
          .catch(() => undefined)) ??
        (remotes.get(number) ?? external.get(number))?.head.sha;
      return sha
        ? send(response, 200, {
            ref: `refs/pull/${number}/head`,
            object: { type: "commit", sha },
          })
        : send(response, 404, {});
    }
    if (request.method === "GET" && url.pathname === `${path}/commits`) {
      // The commits that changed a path, newest first (server plugins/file-index.ts).
      assert.equal(actor, "app");
      const sha = url.searchParams.get("sha") ?? baseBranch;
      const filePath = url.searchParams.get("path");
      const perPage = Number(url.searchParams.get("per_page") ?? "30");
      const page = Number(url.searchParams.get("page") ?? "1");
      const log = await git(
        repository.bare,
        "log",
        `--max-count=${perPage}`,
        `--skip=${(page - 1) * perPage}`,
        "--format=%H%x00%P%x00%aI%x00%cI%x00%s",
        sha,
        "--",
        ...(filePath ? [filePath] : []),
      );
      return send(
        response,
        200,
        log
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const [commit, parents, authored, committed, message] =
              line.split("\0");
            return {
              sha: commit,
              parents: (parents ?? "")
                .split(" ")
                .filter(Boolean)
                .map((parent) => ({ sha: parent })),
              commit: {
                message,
                author: { date: authored },
                committer: { date: committed },
              },
            };
          }),
      );
    }
    if (
      request.method === "GET" &&
      url.pathname.startsWith(`${path}/commits/`) &&
      url.searchParams.has("per_page")
    ) {
      assert.equal(actor, "app");
      const commit = url.pathname.slice((path + "/commits/").length);
      assert(/^[a-f0-9]{40}$/.test(commit));
      const parent = (
        await git(repository.bare, "rev-parse", commit + "^")
      ).trim();
      const all = await fileChanges(parent + ".." + commit);
      const page = Number(url.searchParams.get("page"));
      return send(response, 200, {
        sha: commit,
        parents: [{ sha: parent }],
        files: all.slice((page - 1) * 100, page * 100),
      });
    }
    if (request.method === "GET" && url.pathname.startsWith(`${path}/git/`)) {
      const [, kind, name] = url.pathname.slice(path.length + 1).split("/");
      assert.equal(actor, "app");
      assert(name && (/^[0-9a-f]{40}$/.test(name) || name === baseBranch));
      if (kind === "commits") {
        const tree = (
          await git(repository.bare, "rev-parse", name + "^{tree}")
        ).trim();
        const parents = (
          await git(repository.bare, "rev-list", "--parents", "-n", "1", name)
        )
          .trim()
          .split(" ")
          .slice(1);
        return send(response, 200, {
          sha: name,
          tree: { sha: tree },
          parents: parents.map((parent) => ({ sha: parent })),
        });
      }
      if (kind === "trees") {
        const sha = (
          await git(repository.bare, "rev-parse", name + "^{tree}")
        ).trim();
        const options = url.searchParams.has("recursive") ? ["-r", "-t"] : [];
        const raw = await git(
          repository.bare,
          "ls-tree",
          "-z",
          "-l",
          ...options,
          sha,
        );
        const tree = raw
          .split("\0")
          .filter(Boolean)
          .map((entry) => {
            const tab = entry.indexOf("\t");
            // ls-tree -l pads the size column; GitHub reports size for blobs only.
            const [mode, type, sha, size] = entry.slice(0, tab).split(/ +/);
            return {
              path: entry.slice(tab + 1),
              mode,
              type,
              sha,
              ...(type === "blob" ? { size: Number(size) } : {}),
            };
          });
        return send(response, 200, { sha, truncated: false, tree });
      }
      if (kind === "blobs") {
        const raw = await blobBytes(repository.bare, name);
        // The raw media type answers with the bytes, and a byte range with 206.
        if (String(request.headers.accept).includes("raw")) {
          const range = /^bytes=(\d+)-(\d+)$/.exec(
            String(request.headers.range ?? ""),
          );
          const start = range ? Number(range[1]) : 0;
          const end = range
            ? Math.min(Number(range[2]), raw.length - 1)
            : raw.length - 1;
          response.writeHead(range ? 206 : 200, {
            "content-type": "application/octet-stream",
            "content-length": String(end - start + 1),
            ...(range
              ? { "content-range": `bytes ${start}-${end}/${raw.length}` }
              : {}),
          });
          return response.end(raw.subarray(start, end + 1));
        }
        return send(response, 200, {
          sha: name,
          encoding: "base64",
          content: raw.toString("base64"),
          size: raw.length,
        });
      }
    }
    if (
      request.method === "GET" &&
      url.pathname.startsWith(`${path}/compare/`)
    ) {
      assert.equal(actor, "app");
      if ([...remotes.values()].some((pr) => pr.merged) && failMergedCompare) {
        failMergedCompare = false;
        return send(response, 500, { message: "Comparison unavailable" });
      }
      const rawSpec = url.pathname.slice(`${path}/compare/`.length);
      const separator = rawSpec.indexOf("...");
      assert(separator > 0 && separator + 3 < rawSpec.length);
      const resolveCompareRef = async (raw: string) => {
        const decoded = decodeURIComponent(raw);
        if (/^[a-f0-9]{40}$/.test(decoded)) return decoded;
        if (decoded.startsWith("refs/")) {
          return (
            await git(repository.bare, "rev-parse", "--verify", decoded)
          ).trim();
        }
        return repository.ref(decoded);
      };
      const before = await resolveCompareRef(rawSpec.slice(0, separator));
      const after = await resolveCompareRef(rawSpec.slice(separator + 3));
      // Files changed reads an open PR's merge base with the same one-file
      // compare (07 CF-16) as sync, counted separately from tree sync.
      const mergeBase =
        [...remotes.values()].some(
          (pr) =>
            !pr.merged &&
            pr.state === "open" &&
            pr.base.sha === before &&
            pr.head.sha === after,
        ) || finalPairs.delete(`${before}...${after}`);
      if (mergeBase) mergeBaseReads++;
      if (mergeBase && failNextMergeBase) {
        failNextMergeBase = false;
        return send(response, 500, { message: "Comparison unavailable" });
      }
      if (url.searchParams.get("per_page") === "1" && !mergeBase) {
        treeSync.comparisons++;
        if (treeSync.failNext) {
          treeSync.failNext = false;
          return send(response, 500, {
            message: "File comparison unavailable",
          });
        }
      }
      const counts = (
        await git(
          repository.bare,
          "rev-list",
          "--left-right",
          "--count",
          `${before}...${after}`,
        )
      )
        .trim()
        .split(/\s+/)
        .map(Number);
      const status = counts[0]
        ? counts[1]
          ? "diverged"
          : "behind"
        : counts[1]
          ? "ahead"
          : "identical";
      const history = await git(
        repository.bare,
        "log",
        "--reverse",
        "--format=%H%x00%s",
        `${before}..${after}`,
      );
      const commits = history
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((row) => {
          const [sha, message] = row.split("\0");
          return { sha, commit: { message } };
        });
      const files = await fileChanges(before + "..." + after);
      const size = Number(url.searchParams.get("per_page") ?? 30),
        start = (Number(url.searchParams.get("page") ?? 1) - 1) * size;
      return send(response, 200, {
        status,
        total_commits: commits.length,
        merge_base_commit: {
          sha: (await git(repository.bare, "merge-base", before, after)).trim(),
        },
        commits: commits.slice(start, start + size),
        files: files.slice(0, 300),
      });
    }
    if (
      request.method === "GET" &&
      url.pathname.startsWith(`${path}/issues/`) &&
      url.pathname.endsWith("/timeline")
    ) {
      assert.equal(actor, "app");
      const middle = url.pathname.slice(
        `${path}/issues/`.length,
        -"/timeline".length,
      );
      if (/^\d+$/.test(middle)) {
        const number = Number(middle);
        if (number === 1) return send(response, 200, externalRequests.history);
        if (remotes.has(number) || external.has(number))
          return send(response, 200, []);
      }
    }
    if (route === `GET ${path}/events`) {
      assert.equal(actor, "app");
      return send(response, 200, []);
    }
    throw new Error(`Unexpected fixture request: ${route}`);
  }

  const server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      failures.push(error instanceof Error ? error.message : String(error));
      send(response, 500, { error: "Unexpected GitHub fixture request" });
    });
  });
  const ready = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await ready;
  const address = server.address();
  assert(address && typeof address !== "string");

  return {
    url: `http://127.0.0.1:${address.port}`,
    changes,
    treeSync,
    externalRequests,
    reviews,
    discussions,
    discovery,
    openOnGithub,
    failures,
    methods,
    protection,
    installationRepositories,
    setInstallationRepositoriesStatus(status: number) {
      installationRepositoriesStatus = status;
    },
    collaboratorResponses,
    revokeReviewerAccess() {
      reviewerAccess = "none";
    },
    branchCleanup,
    async mergeExternally(number = 1) {
      const pr = remotes.get(number);
      assert(pr && !pr.draft && !pr.merged);
      await syncBaseSha(pr);
      await repository.merge(
        pr.head.sha,
        "squash",
        "External merge",
        pr.base.ref,
      );
      finalPairs.add(`${pr.base.sha}...${pr.head.sha}`);
      pr.merged = true;
      pr.state = "closed";
      pr.mergedBy = "reviewer";
      pr.updated_at = new Date().toISOString();
    },
    inline,
    replies,
    get mergeCalls() {
      return mergeCalls;
    },
    failNextMergedCompare() {
      failMergedCompare = true;
    },
    failNextMerge(number?: number) {
      failNextMerge = number ?? true;
    },
    setPullReadUnavailable(unavailable: boolean) {
      pullReadUnavailable = unavailable;
    },
    failNextPullRead() {
      failNextPullRead = true;
    },
    failNextMergeBase() {
      failNextMergeBase = true;
    },
    get mergeBaseReads() {
      return mergeBaseReads;
    },
    afterFileRead(callback: () => void) {
      afterNextFileRead = callback;
    },
    beforeMerge(callback?: () => Promise<void>) {
      beforeMerge = callback;
    },
    /** Changes the base branch of an open PR as GitHub's Edit button does. */
    retarget(base: string, number = 1) {
      const pr = remotes.get(number);
      assert(pr && pr.state === "open");
      pr.base.ref = base;
      pr.updated_at = new Date().toISOString();
    },
    /** Opens a PR from the branch's current commit as `actor` on GitHub. */
    async openPull(actor: GithubActor, branch: string, base = baseBranch) {
      const pr = await createPull(actor, {
        title: "Opened on GitHub",
        body: "Opened on GitHub",
        branch,
        base,
        draft: false,
      });
      return pr.number;
    },
    head(sha: string, number = 1) {
      const pr = remotes.get(number);
      assert(pr);
      pr.head.sha = sha;
      try {
        execFileSync(
          "git",
          ["update-ref", `refs/pull/${pr.number}/head`, sha],
          { cwd: repository.bare, stdio: "ignore" },
        );
      } catch {
        // Synthetic test SHAs that do not exist in bare do not have git refs.
      }
    },
    externalReview(
      id: number,
      login: string,
      state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED",
      number = 1,
    ) {
      const reviewId = 9000 + reviews.length;
      reviews.push({
        id: reviewId,
        body: "External review",
        state,
        user: { id, login },
      });
      reviewPull.set(reviewId, number);
    },
    config: {
      organization,
      appId,
      installationId,
      clientId,
      clientSecret,
      privateKey: keys.privateKey
        .export({ type: "pkcs8", format: "pem" })
        .toString(),
    },
    login(actor: GithubActor) {
      return identities[actor].login;
    },
    code(actor: GithubActor, challenge: string) {
      const code = randomUUID();
      oauth.set(code, { actor, challenge });
      return code;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}
