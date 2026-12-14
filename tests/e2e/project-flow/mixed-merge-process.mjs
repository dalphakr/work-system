import assert from "node:assert/strict";
const github = process.env.QA_GITHUB_ORIGIN;
assert.equal(new URL(github).hostname, "127.0.0.1");
const localFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const req = new Request(input, init),
    target = new URL(req.url);
  if (["api.github.com", "github.com"].includes(target.hostname))
    return localFetch(
      new Request(github + target.pathname + target.search, req),
    );
  assert.equal(target.hostname, "127.0.0.1");
  return localFetch(req);
};
