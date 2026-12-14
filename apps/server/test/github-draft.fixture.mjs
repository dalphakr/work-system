// This fetch fixture runs only in the integration-test server subprocess.
const request = globalThis.fetch;
const base = "https://api.github.com";
const repoPath = "/repos/fixture/approvals";
const pullPath = "/repos/fixture/approvals/pulls/11";
const pull = {
  number: 11,
  node_id: "fixture-draft-node",
  html_url: "https://example.test/fixture/approvals/pull/11",
  title: "Delegated draft",
  body: null,
  state: "open",
  merged: false,
  draft: true,
  head: { sha: "1".repeat(40), ref: "topic" },
  base: { ref: "main" },
  mergeable_state: "clean",
  changed_files: 1,
  additions: 1,
  deletions: 0,
  updated_at: new Date().toISOString(),
};
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin !== base) return request(input, init);
  if (
    url.pathname === "/app/installations/999/access_tokens" &&
    init?.method === "POST"
  ) {
    return Response.json({
      token: "fixture-install-token",
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
    });
  }
  const auth = new Headers(init?.headers).get("authorization");
  if (
    auth !== "Bearer fixture-draft-token" &&
    auth !== "Bearer fixture-install-token"
  )
    return new Response(null, { status: 401 });
  if (url.pathname === repoPath && (!init?.method || init.method === "GET"))
    return Response.json({
      allow_squash_merge: true,
      allow_merge_commit: true,
      allow_rebase_merge: false,
    });
  if (url.pathname === pullPath && (!init?.method || init.method === "GET"))
    return Response.json(pull);
  if (
    url.pathname === `${pullPath}/reviews` &&
    (!init?.method || init.method === "GET")
  )
    return Response.json([]);
  if (url.pathname === pullPath && init?.method === "PATCH") {
    const body = JSON.parse(init.body);
    if (body.state !== undefined) {
      if (!["closed", "open"].includes(body.state))
        throw Error("Unexpected PR state");
      pull.state = body.state;
    }
    if (body.title !== undefined) {
      pull.title = body.title;
    }
  } else if (url.pathname === `${pullPath}/merge` && init?.method === "PUT") {
    const body = JSON.parse(init.body);
    if (body.sha !== pull.head.sha)
      return new Response(JSON.stringify({ message: "Head changed" }), {
        status: 409,
      });
    pull.merged = true;
    pull.state = "closed";
    pull.updated_at = new Date().toISOString();
    return Response.json({ merged: true, message: "Pull Request successfully merged" });
  } else if (url.pathname === "/graphql" && init?.method === "POST") {
    const { query, variables } = JSON.parse(init.body);
    if (query.includes("CompletionChecks")) {
      return Response.json({
        data: {
          node: {
            headRefOid: pull.head.sha,
            mergeStateStatus: "CLEAN",
            reviewDecision: "APPROVED",
            repository: { viewerPermission: "WRITE" },
            statusCheckRollup: {
              contexts: {
                nodes: [],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          },
        },
      });
    }
    if (variables.id !== pull.node_id || pull.state !== "open")
      throw Error("Unexpected PR mutation");
    const draft = query.includes("convertPullRequestToDraft");
    if (
      draft === pull.draft ||
      (!draft && !query.includes("markPullRequestReadyForReview"))
    )
      throw Error("Duplicate or unexpected draft mutation");
    pull.draft = draft;
  } else throw Error(`Unknown GitHub fixture endpoint: ${init?.method ?? "GET"} ${url.pathname}`);
  pull.updated_at = new Date().toISOString();
  return Response.json(
    url.pathname === "/graphql"
      ? { data: { pullRequest: { id: pull.node_id } } }
      : pull,
  );
};
