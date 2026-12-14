import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "@work-system/db/connection";
import { models } from "@work-system/db/schema/account";
import {
  projects,
  projectMembers,
  repositoryGrants,
} from "@work-system/db/schema/projects";
import { makeRegistry } from "../src/commands.ts";
import { context } from "../src/context.ts";
import { catalogDevice } from "../src/modules/plugins/tool-catalog.fixture.mjs";
import { readIncluded } from "../src/modules/plugins/included.ts";
import { addRelease } from "../src/modules/plugins/releases.ts";
import { QueryRuntime } from "../src/modules/structured-data/query.ts";
import { listenToCommands } from "./command-http.fixture.mjs";

test("an authenticated desktop registration opens a new bundled Markdown File with its own key", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "registered-file-"));
  const previous = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  let host, runtime;
  t.after(async () => {
    await runtime?.drainForMaintenance();
    await host?.close();
    if (previous === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  host = await openDatabase(dir, undefined, { release: "a".repeat(40) });
  const { db } = host;
  const secret = randomBytes(32).toString("hex");
  const setup = await listenToCommands(t, db, makeRegistry(), secret);
  async function post(origin, command, input, cookie, headers = {}) {
    const response = await fetch(origin + "/api/commands/" + command, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(cookie && { cookie }),
        ...headers,
      },
      body: JSON.stringify(input),
    });
    const value = await response.json();
    if (!response.ok)
      throw Object.assign(new Error(value.error.message), {
        code: value.error.code,
        status: response.status,
      });
    return {
      value,
      cookie: response.headers
        .getSetCookie()
        .find((v) => v.includes("session_token="))
        ?.split(";")[0],
    };
  }
  const ownerProof = catalogDevice(),
    memberProof = catalogDevice();
  const fingerprint = (proof) => ({
    "x-work-system-registration-device": proof.deviceId,
  });
  const password = randomBytes(24).toString("hex"),
    email = "member@example.test";
  const owner = await post(
    setup.origin,
    "setup.createOwner",
    {
      workspaceName: "Binding",
      name: "Owner",
      email: "owner@example.test",
      password,
      client: "desktop",
    },
    undefined,
    fingerprint(ownerProof),
  );
  const workspaceId = owner.value.workspace.id,
    memberId = owner.value.member.id;
  runtime = new QueryRuntime(
    host.userSql,
    workspaceId,
    "test",
    new AbortController().signal,
  );
  runtime.activateVerifiedGeneration("test");
  const { origin } = await listenToCommands(
    t,
    db,
    makeRegistry(host.userSql.available, runtime),
    secret,
  );
  const call = async (cookie, name, input, headers) =>
    (await post(origin, name, input, cookie, headers)).value;
  await db.insert(models).values({
    workspaceId,
    creatorId: memberId,
    alias: "Test",
    modelId: "fixture",
    baseUrl: "http://localhost",
    secret: "",
    keyLast4: "",
  });
  const invite = await call(owner.cookie, "invitation.create", { email });
  const member = await post(
    origin,
    "invitation.accept",
    {
      name: "Member",
      password,
      client: "desktop",
      token: new URL(invite.link).pathname.split("/").at(-1),
    },
    undefined,
    fingerprint(memberProof),
  );
  const projectId = randomUUID();
  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    name: "Notes",
    identifier: "NOTES",
    repository: "qa/notes",
    repositoryId: "19",
    visibility: "private",
    defaultBranch: "main",
  });
  await db.insert(projectMembers).values(
    [memberId, member.value.member.id].map((userId) => ({
      projectId,
      userId,
      role: "member",
    })),
  );
  await db.insert(repositoryGrants).values(
    [memberId, member.value.member.id].map((memberId) => ({
      projectId,
      memberId,
      login: "qa",
      state: "granted",
    })),
  );
  const path = "report.md",
    uri = "ws-file://NOTES/report.md";
  // The packaged acceptance run supplies the actual release catalog. CI uses the
  // source manifest and stand-in HTML, and exercises the same bundled installer.
  const packages = process.env.WORK_SYSTEM_REFERENCE_PACKAGES;
  const manifest = await readFile(
    new URL("../../../plugins/markdown/plugin.json", import.meta.url),
  );
  const source = packages
    ? await readIncluded("markdown", packages)
    : {
        projectId: null,
        path: "markdown",
        commitSha: "a".repeat(40),
        treeSha: "b".repeat(40),
        files: [
          { path: "plugin.json", bytes: manifest },
          ...["viewer", "preview", "global"].map((name) => ({
            path: name + ".html",
            bytes: Buffer.from("<p>Markdown</p>"),
          })),
        ],
      };
  const existing = (await call(owner.cookie, "plugin.list", {})).plugins.find(
    (p) => p.builtIn && p.name === "markdown",
  );
  if (!existing)
    await db.transaction((tx) =>
      addRelease(
        context(tx, { workspaceId, memberId, role: "owner" }),
        source,
        {},
        "markdown",
      ),
    );
  const installed = (await call(owner.cookie, "plugin.list", {})).plugins.find(
    (p) => p.builtIn && p.name === "markdown",
  );
  assert.equal(installed.runOn, null);
  const open = async (cookie, headers) =>
    (
      await call(
        cookie,
        "plugin.open",
        {
          pluginId: installed.id,
          entrypoint: "file",
          filePath: path,
          fileSource: "local",
          projectId,
        },
        headers,
      )
    ).viewId;
  const verify = (cookie, viewId, documentDevice) =>
    call(cookie, "plugin.verifyView", {
      viewId,
      uri,
      operation: "read",
      documentDevice,
    });
  const run = async (cookie, viewId, proof) =>
    call(cookie, "plugin.runLocalDocumentQuery", {
      viewId,
      ...proof,
      uri,
      query_id: (await db.$client`select uuidv7()::text as id`)[0].id,
      block: "rows",
      revision: { etag: "a".repeat(64), revision: 0 },
      documentText: ["```sql rows", "select 7 as n", "```"].join("\n"),
      branch: "original",
      local_changes: [],
    });
  const first = await open(owner.cookie);
  assert.equal(
    (await verify(owner.cookie, first, ownerProof)).resourceUri,
    uri,
  );
  assert.deepEqual((await run(owner.cookie, first, ownerProof)).rows, [["7"]]);
  const invitedView = await open(member.cookie);
  assert.equal(
    (await verify(member.cookie, invitedView, memberProof)).resourceUri,
    uri,
  );
  const signIn = (headers) =>
    post(
      origin,
      "auth.signIn",
      { email, password, client: "desktop" },
      undefined,
      headers,
    );
  const legacy = await signIn();
  const oldView = await open(legacy.cookie, fingerprint(memberProof));
  await assert.rejects(verify(legacy.cookie, oldView, memberProof), {
    code: "forbidden",
  });
  const fresh = await signIn(fingerprint(memberProof));
  // Exercise the normal Better Auth renewal on the same session.
  const [bound] =
    await db.$client`select s.id from work_system_internal.ws_session s
    join work_system_internal.ws_session_registration r on r.session_id=s.id
    where s.user_id=${member.value.member.id} and r.device_id=${memberProof.deviceId}
    order by s.created_at desc limit 1`;
  await db.$client`update work_system_internal.ws_session set expires_at=now()+interval '1 day' where id=${bound.id}`;
  await call(fresh.cookie, "me.get", {});
  const [renewed] =
    await db.$client`select expires_at > now()+interval '2 days' as renewed
    from work_system_internal.ws_session where id=${bound.id}`;
  assert.equal(renewed.renewed, true);
  const freshView = await open(fresh.cookie);
  assert.equal(
    (await verify(fresh.cookie, freshView, memberProof)).resourceUri,
    uri,
  );
  await assert.rejects(run(fresh.cookie, freshView, ownerProof), {
    code: "forbidden",
  });
  await assert.rejects(run(fresh.cookie, oldView, memberProof), {
    code: "forbidden",
  });
  await assert.rejects(run(legacy.cookie, oldView, memberProof), {
    code: "forbidden",
  });
  assert.deepEqual((await run(fresh.cookie, freshView, memberProof)).rows, [
    ["7"],
  ]);
  const browser = await signIn({
    ...fingerprint(memberProof),
    "sec-fetch-site": "same-origin",
  });
  await assert.rejects(
    verify(browser.cookie, await open(browser.cookie), memberProof),
    { code: "forbidden" },
  );
  await db.$client`delete from work_system_internal.project_members where project_id=${projectId} and user_id=${member.value.member.id}`;
  await assert.rejects(run(fresh.cookie, freshView, memberProof), {
    code: "not_found",
  });
  await call(fresh.cookie, "auth.signOut", {});
  await assert.rejects(run(fresh.cookie, freshView, memberProof), {
    status: 401,
  });
});
