import { z } from "zod";
import { type CommandContext, CommandError } from "../../registry.ts";
import { requireProject } from "./access.ts";
import {
  GithubError,
  githubApp,
  installationToken,
  request,
} from "./github.ts";
import { actorFields, githubUser } from "./pull-activity.ts";

const comparison = z.object({
  status: z.enum(["identical", "ahead", "behind", "diverged"]),
  commits: z.array(
    z.object({ sha: z.string(), commit: z.object({ message: z.string() }) }),
  ),
});
const pushEvent = z.object({
  type: z.literal("PushEvent"),
  actor: githubUser,
  created_at: z.string(),
  payload: z.object({ ref: z.string(), before: z.string(), head: z.string() }),
});
type Push = z.infer<typeof pushEvent>;

async function pushesForBranch(base: string, branch: string, token: string) {
  const pushes: Push[] = [];
  // The repository Events API exposes its most recent 300 events.
  for (let page = 1; page <= 3; page++) {
    const events = z
      .array(z.unknown())
      .parse(await request(`${base}/events?per_page=100&page=${page}`, token));
    for (const value of events) {
      const event = pushEvent.safeParse(value);
      if (event.success && event.data.payload.ref === `refs/heads/${branch}`)
        pushes.push(event.data);
    }
    if (events.length < 100) break;
  }
  return pushes;
}

async function pullCommitChanges(
  ctx: CommandContext,
  pull: { projectId: string; headSha: string; headBranch: string },
  headSha: string,
  at: string,
) {
  const fallback = [{ kind: "commit", headSha, createdAt: at, details: {} }];
  const project = await requireProject(ctx, pull.projectId);
  const token = await installationToken(
    await githubApp(ctx, project.repository),
  );
  const base = `/repos/${project.repository}`;
  const commits: z.infer<typeof comparison>["commits"] = [];
  let forced = false;
  try {
    for (let page = 1; ; page++) {
      const batch = comparison.parse(
        await request(
          `${base}/compare/${encodeURIComponent(pull.headSha)}...${encodeURIComponent(headSha)}?per_page=100&page=${page}`,
          token,
        ),
      );
      forced = batch.status === "behind" || batch.status === "diverged";
      commits.push(...batch.commits);
      if (batch.commits.length < 100) break;
    }
  } catch (error) {
    if (
      error instanceof GithubError &&
      [403, 404, 409].includes(error.upstreamStatus)
    )
      return fallback;
    throw error;
  }
  let pushes: Push[] = [];
  try {
    pushes = await pushesForBranch(base, pull.headBranch, token);
  } catch (error) {
    if (
      !(error instanceof GithubError) ||
      ![403, 404].includes(error.upstreamStatus)
    )
      throw error;
  }
  // The commit author is not necessarily the pusher. Assign a push only to
  // its own head or to commits between its verified before/head boundaries.
  const indices = new Map(commits.map((c, i) => [c.sha, i]));
  const bySha = new Map<string, Push>();
  for (const push of pushes.toReversed()) {
    const end = indices.get(push.payload.head);
    if (end !== undefined) {
      const before =
        push.payload.before === pull.headSha
          ? -1
          : indices.get(push.payload.before);
      const range =
        before !== undefined && before < end
          ? commits.slice(before + 1, end + 1)
          : commits.slice(end, end + 1);
      for (const commit of range) bySha.set(commit.sha, push);
    }
    bySha.set(push.payload.head, push);
  }
  const changes = commits.map(({ sha, commit }) => {
    const push = bySha.get(sha);
    return {
      kind: "commit",
      headSha: sha,
      createdAt: push?.created_at ?? at,
      details: {
        commitMessage: commit.message.split("\n")[0],
        githubActor: push && actorFields(push.actor),
      },
    };
  });
  const push = bySha.get(headSha);
  return forced
    ? [
        {
          kind: "force_push",
          headSha,
          createdAt: push?.created_at ?? at,
          details: { githubActor: push && actorFields(push.actor) },
        },
        ...changes,
      ]
    : changes;
}

export async function readCommitActivity(
  ctx: CommandContext,
  pull: {
    projectId: string;
    headSha: string;
    headBranch: string;
    pendingCommitBaseSha: string | null;
  },
  remote: { head: { sha: string }; updated_at: string; merged: boolean },
) {
  const baseSha = pull.pendingCommitBaseSha ?? pull.headSha;
  if (baseSha === remote.head.sha) return { changes: [], pendingBase: null };
  try {
    const changes = await pullCommitChanges(
      ctx,
      { ...pull, headSha: baseSha },
      remote.head.sha,
      remote.updated_at,
    );
    return { changes, pendingBase: null };
  } catch (error) {
    // A confirmed merge and its request receipt must survive an outage while
    // reading commit history. The poller retries the unrecorded range.
    if (
      remote.merged &&
      (error instanceof GithubError ||
        (error instanceof CommandError && error.code === "github_unreachable"))
    )
      return { changes: [], pendingBase: baseSha };
    throw error;
  }
}
