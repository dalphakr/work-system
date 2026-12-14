import { threads } from "@work-system/db/schema/conversations";
import { privatePullDrafts } from "@work-system/db/schema/projects";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import type { CommandContext } from "../../registry.ts";
import { CommandError } from "../../registry.ts";
import { type GitHubCredential, request } from "./github.ts";
import { openGithubPull } from "./pull-create-error.ts";

const sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const gitRef = z.object({
  ref: z.string(),
  sha,
  repo: z.object({ full_name: z.string() }).nullable(),
});
const remoteIdentity = z.object({
  number: z.number(),
  user: z.object({ id: z.number() }),
  state: z.string(),
  body: z.string().nullable(),
  head: gitRef,
  base: gitRef,
});

function publicationInProgress() {
  return new CommandError(
    "pull_publication_in_progress",
    "Finish publishing the reserved private pull request on the device that started it.",
    409,
  );
}

// The caller holds the Issue row. Keep the reservation while the draft is
// private: an interrupted push can have reached GitHub even without a reply.
export async function requirePublicationAvailable(
  ctx: CommandContext,
  issueId: string,
  owner?: { threadId: string; deviceId?: string },
) {
  const [active] = await ctx.db
    .select({
      threadId: privatePullDrafts.threadId,
      deviceId: privatePullDrafts.publicationDeviceId,
    })
    .from(privatePullDrafts)
    .innerJoin(threads, eq(threads.id, privatePullDrafts.threadId))
    .where(
      and(
        eq(privatePullDrafts.issueId, issueId),
        eq(threads.isPrivate, true),
        isNotNull(privatePullDrafts.publicationDeviceId),
      ),
    )
    .limit(1);
  if (
    active &&
    (active.threadId !== owner?.threadId || active.deviceId !== owner.deviceId)
  )
    throw publicationInProgress();
}

export async function requireDeletablePrivatePull(
  ctx: CommandContext,
  threadId: string,
) {
  const [draft] = await ctx.db
    .select({ deviceId: privatePullDrafts.publicationDeviceId })
    .from(privatePullDrafts)
    .where(eq(privatePullDrafts.threadId, threadId));
  if (draft?.deviceId) throw publicationInProgress();
}

export function publicationMarker(threadId: string) {
  return `<!-- work-system-pull:${threadId} -->`;
}

type BranchPublication = {
  repository: string;
  branch: string;
  baseBranch: string;
  threadId: string;
  githubUserId: string;
};

export async function checkPublicationBranch(
  token: GitHubCredential,
  input: BranchPublication,
  expectedHeadSha?: string,
) {
  const { repository, branch, baseBranch } = input;
  const params = new URLSearchParams({
    head: repository.split("/")[0] + ":" + branch,
    state: "all",
    per_page: "100",
  });
  let number: number | undefined;
  for (let page = 1; ; page++) {
    params.set("page", String(page));
    const candidates = z
      .array(remoteIdentity)
      .parse(await request("/repos/" + repository + "/pulls?" + params, token));
    for (const pull of candidates) {
      if (
        !matchesPublicationRepository(pull.head.repo?.full_name, repository) ||
        pull.head.ref !== branch
      )
        continue;
      if (
        pull.base.ref === baseBranch &&
        matchesPublicationRepository(pull.base.repo?.full_name, repository) &&
        ownsPublication(pull, input)
      ) {
        if (
          pull.state !== "open" ||
          (expectedHeadSha && pull.head.sha !== expectedHeadSha)
        )
          throw changedPublication();
        number = pull.number;
      } else if (pull.state === "open")
        throw new CommandError(
          "open_pull_request_exists",
          "Another pull request already uses this branch.",
          409,
        );
    }
    if (candidates.length < 100) return number;
  }
}

const changedPublication = () =>
  new CommandError(
    "pull_request_changed",
    "The pushed branch or pull request changed. Review it before publishing.",
    409,
  );

function matchesPublicationRepository(
  name: string | undefined,
  repository: string,
) {
  return name?.toLowerCase() === repository.toLowerCase();
}

function ownsPublication(
  pull: z.output<typeof remoteIdentity>,
  input: BranchPublication,
) {
  return (
    String(pull.user.id) === input.githubUserId &&
    pull.body?.endsWith(publicationMarker(input.threadId))
  );
}

export async function ensurePrivatePullOnGitHub(
  token: GitHubCredential,
  input: {
    repository: string;
    branch: string;
    baseBranch: string;
    expectedHeadSha: string;
    threadId: string;
    githubUserId: string;
    title: string;
    body: string;
    draft: boolean;
  },
) {
  sha.parse(input.expectedHeadSha);
  const { repository, branch, baseBranch, expectedHeadSha } = input;
  const root = `/repos/${repository}`,
    path = `${root}/pulls`,
    marker = publicationMarker(input.threadId);
  const branchPath = branch.split("/").map(encodeURIComponent).join("/");
  const ref = z
    .object({ object: z.object({ type: z.literal("commit"), sha }) })
    .parse(await request(`${root}/git/ref/heads/${branchPath}`, token));
  if (ref.object.sha !== expectedHeadSha) throw changedPublication();
  let number = await checkPublicationBranch(token, input, expectedHeadSha);
  number ??= z.object({ number: z.number() }).parse(
    await openGithubPull(path, token, {
      title: input.title,
      body: `${input.body}\n\n${marker}`,
      head: branch,
      base: baseBranch,
      draft: input.draft,
    }),
  ).number;
  const raw = await request(`${path}/${number}`, token);
  const pull = remoteIdentity.parse(raw);
  if (
    pull.number !== number ||
    pull.state !== "open" ||
    !ownsPublication(pull, input) ||
    !matchesPublicationRepository(pull.head.repo?.full_name, repository) ||
    !matchesPublicationRepository(pull.base.repo?.full_name, repository) ||
    pull.head.ref !== branch ||
    pull.head.sha !== expectedHeadSha ||
    pull.base.ref !== baseBranch
  )
    throw changedPublication();
  return raw;
}

export async function isPendingPrivatePublication(
  ctx: CommandContext,
  body: string | null,
  issueId: string,
  branch: string,
  authorId: string | null,
) {
  const id = /<!-- work-system-pull:([0-9a-f-]{36}) -->$/i.exec(
    body ?? "",
  )?.[1];
  if (!id) return false;
  const [draft] = await ctx.db
    .select({ id: privatePullDrafts.threadId })
    .from(privatePullDrafts)
    .innerJoin(threads, eq(threads.id, privatePullDrafts.threadId))
    .where(
      and(
        eq(privatePullDrafts.threadId, id),
        eq(privatePullDrafts.issueId, issueId),
        eq(privatePullDrafts.branch, branch),
        // Keep a reserved draft private if its GitHub account disconnected.
        authorId ? eq(threads.authorId, authorId) : undefined,
        eq(threads.isPrivate, true),
        isNull(threads.deletedAt),
      ),
    );
  return !!draft;
}
