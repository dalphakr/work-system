import assert from "node:assert/strict";
import { createHash, createSign } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { git } from "../../../apps/local/src/projects.ts";
import { type GithubActor, startGithub } from "./github.ts";
import {
  baseBranch,
  createRepository,
  repositoryName,
  selectedPath,
} from "./repository.ts";

function signAppJwt(appId: string, privateKey: string) {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    iat: now - 60,
    exp: now + 300,
    iss: appId,
  })}`;
  const signature = createSign("RSA-SHA256")
    .update(body)
    .sign(privateKey)
    .toString("base64url");
  return `${body}.${signature}`;
}

async function requestJson(
  baseUrl: string,
  pathname: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
) {
  const response = await fetch(new URL(pathname, baseUrl), {
    method: options.method ?? "GET",
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.body !== undefined
        ? { "content-type": "application/json" }
        : {}),
      ...options.headers,
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  return {
    status: response.status,
    headers: response.headers,
    body: await response.json(),
  };
}

async function setupFixture(t: test.TestContext) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "work-system github multi pr ")),
  );
  const repository = await createRepository(directory);
  const github = await startGithub(repository);
  t.after(async () => {
    await github.close();
    await rm(directory, { recursive: true, force: true });
  });

  const jwt = signAppJwt(github.config.appId, github.config.privateKey);
  const tokenRes = await requestJson(
    github.url,
    `/app/installations/${github.config.installationId}/access_tokens`,
    { method: "POST", token: jwt },
  );
  assert.equal(tokenRes.status, 201);
  const appToken = String((tokenRes.body as { token: string }).token);

  async function oauthToken(actor: GithubActor) {
    const verifier = `verifier-${actor}-1234567890`;
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const code = github.code(actor, challenge);
    const res = await requestJson(github.url, "/login/oauth/access_token", {
      method: "POST",
      body: {
        client_id: github.config.clientId,
        client_secret: github.config.clientSecret,
        code,
        code_verifier: verifier,
      },
    });
    assert.equal(res.status, 200);
    return String((res.body as { access_token: string }).access_token);
  }

  return {
    directory,
    repository,
    github,
    appToken,
    oauthToken,
    authorToken: await oauthToken("author"),
    reviewerToken: await oauthToken("reviewer"),
  };
}

test("GitHub test double handles multiple PRs with independent refs, compare, files, and merges", async (t) => {
  const {
    directory,
    repository,
    github,
    appToken,
    authorToken,
    reviewerToken,
  } = await setupFixture(t);
  const repoPath = `/repos/${repositoryName}`;
  const initialMain = await repository.ref(baseBranch);

  // Branch 1 from initial main: modifies release notes.md and adds a binary file.
  const binaryBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 1, 2, 3,
  ]);
  await git(repository.worktree, "checkout", "-b", "feature-one", initialMain);
  await writeFile(join(repository.worktree, selectedPath), "PR 1 notes.\n");
  await writeFile(join(repository.worktree, "preview.bin"), binaryBytes);
  await git(repository.worktree, "add", "--", selectedPath, "preview.bin");
  await git(repository.worktree, "commit", "-m", "PR one changes");
  await git(
    repository.worktree,
    "push",
    repository.bare,
    "HEAD:refs/heads/feature-one",
  );
  const sha1 = await repository.ref("feature-one");

  // Branch 2 also from initial main: adds second.md (so after PR 1 merges, main and feature-two diverge).
  await git(repository.worktree, "checkout", "-b", "feature-two", initialMain);
  await writeFile(join(repository.worktree, "second.md"), "PR 2 content.\n");
  await git(repository.worktree, "add", "--", "second.md");
  await git(repository.worktree, "commit", "-m", "PR two changes");
  await git(
    repository.worktree,
    "push",
    repository.bare,
    "HEAD:refs/heads/feature-two",
  );
  const sha2 = await repository.ref("feature-two");

  // Create PR #1 (draft) and PR #2 (ready) via HTTP.
  const created1 = await requestJson(github.url, `${repoPath}/pulls`, {
    method: "POST",
    token: authorToken,
    body: {
      title: "First pull request",
      body: "Body one",
      head: "feature-one",
      base: baseBranch,
      draft: true,
    },
  });
  assert.equal(created1.status, 201);
  assert.equal((created1.body as { number: number }).number, 1);

  const created2 = await requestJson(github.url, `${repoPath}/pulls`, {
    method: "POST",
    token: authorToken,
    body: {
      title: "Second pull request",
      body: "Body two",
      head: "feature-two",
      base: baseBranch,
      draft: false,
    },
  });
  assert.equal(created2.status, 201);
  assert.equal((created2.body as { number: number }).number, 2);

  // Verify refs/pull/{n}/head in bare repository and via HTTP git/ref endpoint.
  assert.equal(
    (
      await git(repository.bare, "rev-parse", "--verify", "refs/pull/1/head")
    ).trim(),
    sha1,
  );
  assert.equal(
    (
      await git(repository.bare, "rev-parse", "--verify", "refs/pull/2/head")
    ).trim(),
    sha2,
  );
  const ref1 = await requestJson(
    github.url,
    `${repoPath}/git/ref/pull/1/head`,
    { token: appToken },
  );
  assert.equal(ref1.status, 200);
  assert.equal((ref1.body as { object: { sha: string } }).object.sha, sha1);
  const ref2 = await requestJson(
    github.url,
    `${repoPath}/git/ref/pull/2/head`,
    { token: appToken },
  );
  assert.equal(ref2.status, 200);
  assert.equal((ref2.body as { object: { sha: string } }).object.sha, sha2);

  // Verify GET /pulls filtering by head and listing as app.
  const listByHead2 = await requestJson(
    github.url,
    `${repoPath}/pulls?state=open&head=project-flow:feature-two&base=${baseBranch}`,
    { token: authorToken },
  );
  assert.equal(listByHead2.status, 200);
  assert.deepEqual(
    (listByHead2.body as { number: number }[]).map((row) => row.number),
    [2],
  );
  const listAll = await requestJson(
    github.url,
    `${repoPath}/pulls?state=all&sort=updated&direction=desc&per_page=100&page=1`,
    { token: appToken },
  );
  assert.equal(listAll.status, 200);
  assert.deepEqual(
    (listAll.body as { number: number }[])
      .map((row) => row.number)
      .sort((a, b) => a - b),
    [1, 2],
  );

  // Verify PR #1 and PR #2 details and files independently.
  const detail1 = await requestJson(github.url, `${repoPath}/pulls/1`, {
    token: appToken,
  });
  assert.equal(detail1.status, 200);
  assert.equal((detail1.body as { number: number }).number, 1);
  assert.equal((detail1.body as { node_id: string }).node_id, "fixture-pull-1");
  assert.equal((detail1.body as { head: { sha: string } }).head.sha, sha1);
  assert.equal(
    (detail1.body as { base: { sha: string } }).base.sha,
    initialMain,
  );

  const detail2 = await requestJson(github.url, `${repoPath}/pulls/2`, {
    token: appToken,
  });
  assert.equal(detail2.status, 200);
  assert.equal((detail2.body as { number: number }).number, 2);
  assert.equal((detail2.body as { node_id: string }).node_id, "fixture-pull-2");
  assert.equal((detail2.body as { head: { sha: string } }).head.sha, sha2);
  assert.equal(
    (detail2.body as { base: { sha: string } }).base.sha,
    initialMain,
  );

  const files1 = await requestJson(github.url, `${repoPath}/pulls/1/files`, {
    token: appToken,
  });
  assert.equal(files1.status, 200);
  assert.deepEqual(
    (files1.body as { filename: string }[]).map((f) => f.filename).sort(),
    ["preview.bin", selectedPath],
  );

  const files2BeforeMerge = await requestJson(
    github.url,
    `${repoPath}/pulls/2/files`,
    { token: appToken },
  );
  assert.equal(files2BeforeMerge.status, 200);
  assert.deepEqual(
    (files2BeforeMerge.body as { filename: string; status: string }[]).map(
      ({ filename, status }) => ({ filename, status }),
    ),
    [{ filename: "second.md", status: "added" }],
  );

  // Mark PR #1 ready via GraphQL and merge it with automatic branch cleanup enabled.
  github.branchCleanup.automatic = true;
  const ready1 = await requestJson(github.url, "/graphql", {
    method: "POST",
    token: authorToken,
    body: {
      query:
        "mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{id}}}",
      variables: { id: "fixture-pull-1" },
    },
  });
  assert.equal(ready1.status, 200);

  const merge1 = await requestJson(github.url, `${repoPath}/pulls/1/merge`, {
    method: "PUT",
    token: reviewerToken,
    body: {
      sha: sha1,
      merge_method: "squash",
      commit_title: "First pull request (#1)",
    },
  });
  assert.equal(merge1.status, 200);
  const mainAfterPr1 = (merge1.body as { sha: string }).sha;
  assert.equal(await repository.ref(baseBranch), mainAfterPr1);
  assert.notEqual(mainAfterPr1, initialMain);

  // Even after automatic branch cleanup deletes refs/heads/feature-one, refs/pull/1/head remains fetchable.
  await assert.rejects(repository.ref("feature-one"));
  assert.equal(
    (
      await git(repository.bare, "rev-parse", "--verify", "refs/pull/1/head")
    ).trim(),
    sha1,
  );
  const freshClone = join(directory, "fresh-clone");
  await git(
    directory,
    "clone",
    "--branch",
    baseBranch,
    repository.bare,
    freshClone,
  );
  await git(freshClone, "fetch", "--no-tags", "origin", sha1);
  assert.equal(
    (await git(freshClone, "rev-parse", "--verify", `${sha1}^{commit}`)).trim(),
    sha1,
  );

  // PR #1 stays merged with its frozen base SHA; PR #2 sees updated main as base.sha,
  // compare(base...head) resolves initialMain as merge_base_commit, and PR #2 files exclude PR #1's files.
  const mergedDetail1 = await requestJson(github.url, `${repoPath}/pulls/1`, {
    token: appToken,
  });
  assert.equal((mergedDetail1.body as { merged: boolean }).merged, true);
  assert.equal((mergedDetail1.body as { state: string }).state, "closed");
  assert.equal(
    (mergedDetail1.body as { base: { sha: string } }).base.sha,
    initialMain,
  );

  const openDetail2 = await requestJson(github.url, `${repoPath}/pulls/2`, {
    token: appToken,
  });
  assert.equal((openDetail2.body as { state: string }).state, "open");
  assert.equal((openDetail2.body as { merged: boolean }).merged, false);
  assert.equal(
    (openDetail2.body as { base: { sha: string } }).base.sha,
    mainAfterPr1,
  );

  const compare2 = await requestJson(
    github.url,
    `${repoPath}/compare/${mainAfterPr1}...${sha2}?per_page=1`,
    { token: appToken },
  );
  assert.equal(compare2.status, 200);
  assert.equal(
    (compare2.body as { merge_base_commit: { sha: string } }).merge_base_commit
      .sha,
    initialMain,
  );
  assert.equal((compare2.body as { status: string }).status, "diverged");
  assert.deepEqual(
    (compare2.body as { files: { filename: string }[] }).files.map(
      (f) => f.filename,
    ),
    ["second.md"],
  );

  const files2AfterPr1Merge = await requestJson(
    github.url,
    `${repoPath}/pulls/2/files`,
    { token: appToken },
  );
  assert.equal(files2AfterPr1Merge.status, 200);
  assert.deepEqual(
    (files2AfterPr1Merge.body as { filename: string }[]).map((f) => f.filename),
    ["second.md"],
  );

  // Merge PR #2 into main (tests second repository.merge call on same repo).
  const merge2 = await requestJson(github.url, `${repoPath}/pulls/2/merge`, {
    method: "PUT",
    token: reviewerToken,
    body: {
      sha: sha2,
      merge_method: "squash",
      commit_title: "Second pull request (#2)",
    },
  });
  assert.equal(merge2.status, 200);
  const mainAfterPr2 = (merge2.body as { sha: string }).sha;
  assert.equal(await repository.ref(baseBranch), mainAfterPr2);
  assert.equal(
    await git(repository.bare, "show", `${mainAfterPr2}:${selectedPath}`),
    "PR 1 notes.\n",
  );
  assert.equal(
    await git(repository.bare, "show", `${mainAfterPr2}:second.md`),
    "PR 2 content.\n",
  );

  // Create and merge PR #3 targeting a separate base branch ("release").
  await git(repository.bare, "update-ref", "refs/heads/release", initialMain);
  await git(repository.worktree, "checkout", "-b", "release-fix", initialMain);
  await writeFile(join(repository.worktree, "release.md"), "Release fix.\n");
  await git(repository.worktree, "add", "--", "release.md");
  await git(repository.worktree, "commit", "-m", "Release fix");
  await git(
    repository.worktree,
    "push",
    repository.bare,
    "HEAD:refs/heads/release-fix",
  );
  const sha3 = await repository.ref("release-fix");

  const created3 = await requestJson(github.url, `${repoPath}/pulls`, {
    method: "POST",
    token: reviewerToken,
    body: {
      title: "Third pull request on release",
      body: "Body three",
      head: "release-fix",
      base: "release",
      draft: false,
    },
  });
  assert.equal(created3.status, 201);
  assert.equal((created3.body as { number: number }).number, 3);
  assert.equal(
    (
      await git(repository.bare, "rev-parse", "--verify", "refs/pull/3/head")
    ).trim(),
    sha3,
  );

  const detail3 = await requestJson(github.url, `${repoPath}/pulls/3`, {
    token: appToken,
  });
  assert.equal((detail3.body as { base: { ref: string } }).base.ref, "release");
  assert.equal(
    (detail3.body as { base: { sha: string } }).base.sha,
    initialMain,
  );
  assert.equal((detail3.body as { head: { sha: string } }).head.sha, sha3);

  const merge3 = await requestJson(github.url, `${repoPath}/pulls/3/merge`, {
    method: "PUT",
    token: authorToken,
    body: {
      sha: sha3,
      merge_method: "squash",
      commit_title: "Third pull request (#3)",
    },
  });
  assert.equal(merge3.status, 200);
  const releaseAfterPr3 = (merge3.body as { sha: string }).sha;
  assert.equal(await repository.ref("release"), releaseAfterPr3);
  assert.equal(await repository.ref(baseBranch), mainAfterPr2);

  // Verify #1246 endpoints (commits, git/commits parents, git/trees blob size, raw/Range blobs) keep working.
  const commitsRes = await requestJson(
    github.url,
    `${repoPath}/commits?sha=${mainAfterPr2}&path=preview.bin`,
    { token: appToken },
  );
  assert.equal(commitsRes.status, 200);
  assert.equal((commitsRes.body as unknown[]).length, 1);

  const treeRes = await requestJson(
    github.url,
    `${repoPath}/git/trees/${mainAfterPr2}?recursive=1`,
    { token: appToken },
  );
  assert.equal(treeRes.status, 200);
  const binEntry = (
    treeRes.body as {
      tree: { path: string; type: string; sha: string; size?: number }[];
    }
  ).tree.find((entry) => entry.path === "preview.bin");
  assert(binEntry);
  assert.equal(binEntry.size, binaryBytes.length);

  const rangeRes = await fetch(
    new URL(`${repoPath}/git/blobs/${binEntry.sha}`, github.url),
    {
      headers: {
        authorization: `Bearer ${appToken}`,
        accept: "application/vnd.github.raw+json",
        range: "bytes=0-3",
      },
    },
  );
  assert.equal(rangeRes.status, 206);
  assert.deepEqual(
    Buffer.from(await rangeRes.arrayBuffer()),
    binaryBytes.subarray(0, 4),
  );

  assert.deepEqual(github.failures, []);
});

test("per-PR reviews, requested reviewers, GraphQL operations, and helper overrides stay isolated", async (t) => {
  const { repository, github, appToken, authorToken, reviewerToken } =
    await setupFixture(t);
  const repoPath = `/repos/${repositoryName}`;
  const initialMain = await repository.ref(baseBranch);

  const pushBranch = async (
    branch: string,
    filename: string,
    text: string,
    from = initialMain,
  ) => {
    await git(repository.worktree, "checkout", "-B", branch, from);
    await writeFile(join(repository.worktree, filename), text);
    await git(repository.worktree, "add", "--", filename);
    await git(repository.worktree, "commit", "-m", `Update ${filename}`);
    await git(
      repository.worktree,
      "push",
      repository.bare,
      `HEAD:refs/heads/${branch}`,
    );
    return repository.ref(branch);
  };

  const sha1 = await pushBranch("branch-a", selectedPath, "Branch A.\n");
  const sha2 = await pushBranch("branch-b", "second.md", "Branch B.\n");
  const shaExternal = await pushBranch("branch-ext", "ext.md", "External.\n");

  // Create PR #1, add external PR #2, then create next PR -> should receive number #3.
  const pr1 = await requestJson(github.url, `${repoPath}/pulls`, {
    method: "POST",
    token: authorToken,
    body: {
      title: "PR 1",
      body: "Body 1",
      head: "branch-a",
      base: baseBranch,
      draft: true,
    },
  });
  assert.equal(pr1.status, 201);
  assert.equal((pr1.body as { number: number }).number, 1);

  await github.openOnGithub(2, "branch-ext", { sha: shaExternal });
  assert.equal(
    (
      await git(repository.bare, "rev-parse", "--verify", "refs/pull/2/head")
    ).trim(),
    shaExternal,
  );

  const pr3 = await requestJson(github.url, `${repoPath}/pulls`, {
    method: "POST",
    token: authorToken,
    body: {
      title: "PR 3",
      body: "Body 3",
      head: "branch-b",
      base: baseBranch,
      draft: false,
    },
  });
  assert.equal(pr3.status, 201);
  assert.equal((pr3.body as { number: number }).number, 3);

  // Branch-name and refs/pull/{n}/head compare works.
  const branchCompare = await requestJson(
    github.url,
    `${repoPath}/compare/${baseBranch}...refs/pull/3/head?per_page=1`,
    { token: appToken },
  );
  assert.equal(branchCompare.status, 200);
  assert.equal(
    (branchCompare.body as { merge_base_commit: { sha: string } })
      .merge_base_commit.sha,
    initialMain,
  );

  // Request reviewer on PR #3 only; PR #1 should have no requested reviewers.
  const req3 = await requestJson(
    github.url,
    `${repoPath}/pulls/3/requested_reviewers`,
    {
      method: "POST",
      token: authorToken,
      body: { reviewers: [github.login("reviewer")] },
    },
  );
  assert.equal(req3.status, 201);
  const d1 = await requestJson(github.url, `${repoPath}/pulls/1`, {
    token: appToken,
  });
  const d3 = await requestJson(github.url, `${repoPath}/pulls/3`, {
    token: appToken,
  });
  assert.deepEqual(
    (d1.body as { requested_reviewers: unknown[] }).requested_reviewers,
    [],
  );
  assert.deepEqual(
    (
      d3.body as { requested_reviewers: { login: string }[] }
    ).requested_reviewers.map((r) => r.login),
    [github.login("reviewer")],
  );

  // Submit review + inline comment + reply on PR #3; PR #1 reviews/comments remain empty.
  const rev3 = await requestJson(github.url, `${repoPath}/pulls/3/reviews`, {
    method: "POST",
    token: reviewerToken,
    body: {
      commit_id: sha2,
      event: "COMMENT",
      body: "Looks good on PR 3",
      comments: [
        { path: "second.md", line: 1, side: "RIGHT", body: "Inline on PR 3" },
      ],
    },
  });
  assert.equal(rev3.status, 201);

  const comments3 = await requestJson(
    github.url,
    `${repoPath}/pulls/3/comments`,
    { token: appToken },
  );
  const comments1 = await requestJson(
    github.url,
    `${repoPath}/pulls/1/comments`,
    { token: appToken },
  );
  assert.equal((comments1.body as unknown[]).length, 0);
  const inline3 = comments3.body as { id: number; node_id: string }[];
  assert.equal(inline3.length, 1);

  const reply3 = await requestJson(
    github.url,
    `${repoPath}/pulls/3/comments/${inline3[0]?.id}/replies`,
    { method: "POST", token: authorToken, body: { body: "Reply on PR 3" } },
  );
  assert.equal(reply3.status, 201);

  // GraphQL InlineReviewPositions and CompletionChecks resolve PR #3 node_id & headSha.
  const positions = await requestJson(github.url, "/graphql", {
    method: "POST",
    token: appToken,
    body: {
      query: "query InlineReviewPositions($ids:[ID!]!){nodes(ids:$ids){id}}",
      variables: { ids: [inline3[0]?.node_id] },
    },
  });
  assert.equal(positions.status, 200);
  assert.deepEqual(
    (
      positions.body as {
        data: { nodes: { pullRequest: { id: string; headRefOid: string } }[] };
      }
    ).data.nodes[0]?.pullRequest,
    { id: "fixture-pull-3", headRefOid: sha2 },
  );

  const checks3 = await requestJson(github.url, "/graphql", {
    method: "POST",
    token: reviewerToken,
    body: {
      query:
        "query CompletionChecks($pull:ID!,$after:String){node(id:$pull){id}}",
      variables: { pull: "fixture-pull-3", after: null },
    },
  });
  assert.equal(checks3.status, 200);
  assert.equal(
    (checks3.body as { data: { node: { headRefOid: string } } }).data.node
      .headRefOid,
    sha2,
  );

  // Close and reopen PR #3 via PATCH.
  const closed3 = await requestJson(github.url, `${repoPath}/pulls/3`, {
    method: "PATCH",
    token: authorToken,
    body: { state: "closed" },
  });
  assert.equal(closed3.status, 200);
  assert.equal((closed3.body as { state: string }).state, "closed");
  const reopened3 = await requestJson(github.url, `${repoPath}/pulls/3`, {
    method: "PATCH",
    token: authorToken,
    body: { state: "open" },
  });
  assert.equal(reopened3.status, 200);
  assert.equal((reopened3.body as { state: string }).state, "open");

  // Advance PR #3 head via github.head(sha, 3) and verify refs/pull/3/head updates while PR #1 stays at sha1.
  const sha2Next = await pushBranch(
    "branch-b",
    "second.md",
    "Branch B revised.\n",
    sha2,
  );
  github.head(sha2Next, 3);
  assert.equal(
    (
      await git(repository.bare, "rev-parse", "--verify", "refs/pull/3/head")
    ).trim(),
    sha2Next,
  );
  assert.equal(
    (
      await git(repository.bare, "rev-parse", "--verify", "refs/pull/1/head")
    ).trim(),
    sha1,
  );

  // Merge PR #3 externally and delete its branch via DeleteMergedIssueBranch GraphQL mutation.
  await github.mergeExternally(3);
  const del3 = await requestJson(github.url, "/graphql", {
    method: "POST",
    token: appToken,
    body: {
      query:
        "mutation DeleteMergedIssueBranch($input:UpdateRefsInput!){updateRefs(input:$input){clientMutationId}}",
      variables: {
        input: {
          repositoryId: "fixture-repository-703",
          refUpdates: [
            {
              name: "refs/heads/branch-b",
              beforeOid: sha2Next,
              afterOid: "0".repeat(40),
            },
          ],
        },
      },
    },
  });
  assert.equal(del3.status, 200);
  assert.equal((del3.body as { errors?: unknown[] }).errors, undefined);
  await assert.rejects(repository.ref("branch-b"));
  assert.equal(
    (
      await git(repository.bare, "rev-parse", "--verify", "refs/pull/3/head")
    ).trim(),
    sha2Next,
  );

  // Issue timeline for PR #3 returns [] instead of throwing.
  const timeline3 = await requestJson(
    github.url,
    `${repoPath}/issues/3/timeline`,
    { token: appToken },
  );
  assert.equal(timeline3.status, 200);
  assert.deepEqual(timeline3.body, []);

  assert.deepEqual(github.failures, []);
});

test("a third OAuth member has independent repository permission and review identity", async (t) => {
  const { github, repository, appToken, reviewerToken, oauthToken } =
    await setupFixture(t);
  const token = await oauthToken("third");
  assert.notEqual(token, reviewerToken);
  assert.deepEqual((await requestJson(github.url, "/user", { token })).body, {
    id: 713,
    login: "flow-third",
  });
  const path = "/repos/" + repositoryName;
  const permission = () =>
    requestJson(github.url, path + "/collaborators/flow-third/permission", {
      token: appToken,
    });
  assert.deepEqual((await permission()).body, { permission: "write" });
  github.protection.canWrite.third = false;
  assert.deepEqual((await permission()).body, { permission: "read" });
  assert.equal(github.protection.canWrite.reviewer, true);
  github.protection.canWrite.third = true;
  await git(repository.worktree, "checkout", "-b", "third-review");
  await git(
    repository.worktree,
    "commit",
    "--allow-empty",
    "-m",
    "Review this head",
  );
  await git(repository.worktree, "push", repository.bare, "third-review");
  const number = await github.openPull("author", "third-review");
  const head = await repository.ref("third-review");
  const review = await requestJson(
    github.url,
    path + "/pulls/" + number + "/reviews",
    {
      method: "POST",
      token,
      body: {
        event: "APPROVE",
        commit_id: head,
        body: "Third reviewer",
        comments: [],
      },
    },
  );
  assert.equal(review.status, 201);
  assert.equal(github.reviews.at(-1)?.user.id, 713);
  assert.equal(github.reviews.at(-1)?.commit_id, head);
});
