import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
export async function exerciseGithubAddressStatus({
  owner,
  member,
  parallelOwner,
  sql,
  requestBase,
  deliver,
}) {
  const a = "https://address-a.example.test",
    b = "https://address-b.example.test";
  const apply = (address) =>
    owner("server.setPublicAddress", { address, mode: "apply" });
  const status = async (origin, callback, webhook) => {
    const { addressStatus, management } = await owner(
      "projects.github.status",
      { includeAddressStatus: true },
    );
    assert.deepEqual(addressStatus, {
      callback: {
        url: origin && origin + "/github/callback",
        verified: callback,
      },
      webhook: { url: origin && origin + "/github/webhook", verified: webhook },
    });
    assert.equal(management.delivery, webhook ? "webhooks" : "polling");
  };
  const begin = async () =>
    new URL(
      (await owner("projects.github.authorize", {})).url,
    ).searchParams.get("state");
  const receipt = async (origin, state, code) => {
    const path = new URL("/github/callback", requestBase());
    path.search = new URLSearchParams({ code, state });
    return fetch(path, {
      headers: { "x-forwarded-host": new URL(origin).host },
    });
  };
  const finish = (state, code, expected = 200) =>
    owner("projects.github.connect", { state, code }, expected);
  const signed = (origin) =>
    deliver({
      host: new URL(origin).host,
      event: "repository",
      payload: {
        installation: { id: 702 },
        repository: { id: 703 },
        action: "renamed",
      },
    });
  await apply(a);
  await status(a, false, false);
  assert.ok(!("addressStatus" in (await owner("projects.github.status", {}))));
  assert.ok(
    !(
      "addressStatus" in
      (await member("projects.github.status", { includeAddressStatus: true }))
    ),
  );
  assert.equal(
    (await receipt(a, randomBytes(32).toString("base64url"), "good")).status,
    400,
  );
  let state = await begin();
  assert.equal((await receipt(a, state, "declined")).status, 200);
  await finish(state, "declined", 403);
  await status(a, false, false);
  state = await begin();
  assert.equal((await receipt(b, state, "good")).status, 200);
  await finish(state, "good");
  await status(a, false, false);
  state = await begin();
  assert.equal((await receipt(a, state, "good")).status, 200);
  await status(a, false, false);
  await finish(state, "good");
  await finish(state, "good", 403);
  await status(a, true, false);
  const delayed = await begin();
  await apply(b);
  await status(b, false, false);
  await signed(a);
  await status(b, false, false);
  await signed(b);
  await status(b, false, true);
  await apply(a);
  await status(a, false, false);
  assert.equal((await receipt(a, delayed, "good")).status, 200);
  await finish(delayed, "good");
  await status(a, false, false);
  await signed(a);
  await status(a, false, true);
  state = await begin();
  assert.equal((await receipt(a, state, "good")).status, 200);
  await finish(state, "good");
  await status(a, true, true);
  // Hold exactly the relation read by listVerifiedWebhookWorkspaces so the
  // second login can apply a different origin while the first query waits.
  const changeDuringRead = async (next) => {
    let pending;
    await sql.begin(async (tx) => {
      await tx`lock table work_system_internal.project_github_webhook_state in access exclusive mode`;
      const [{ pid }] = await tx`select pg_backend_pid() as pid`;
      pending = owner("projects.github.status", { includeAddressStatus: true });
      const deadline = Date.now() + 5000;
      for (;;) {
        const [{ waiting }] =
          await sql`select exists(select from pg_stat_activity where
          ${pid}::integer = any(pg_blocking_pids(pid)) and query like '%project_github_webhook_keys%') as waiting`;
        if (waiting) break;
        assert.ok(
          Date.now() < deadline,
          "status did not reach the webhook query",
        );
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await parallelOwner("server.setPublicAddress", {
        address: next,
        mode: "apply",
      });
    });
    const { addressStatus, management } = await pending;
    assert.deepEqual(addressStatus.callback, {
      url: a + "/github/callback",
      verified: true,
    });
    assert.deepEqual(addressStatus.webhook, {
      url: a + "/github/webhook",
      verified: true,
    });
    assert.equal(management.webhook.url, addressStatus.webhook.url);
    assert.equal(management.webhook.verified, true);
    await status(next, false, false);
  };
  await changeDuringRead(b);
  await apply(a);
  state = await begin();
  await receipt(a, state, "good");
  await finish(state, "good");
  await signed(a);
  await changeDuringRead(null);
}
