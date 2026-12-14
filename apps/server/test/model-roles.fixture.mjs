import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

// P-148, P-161: every member registers workspace models, including the ones
// that call a typed address. Only cloud metadata addresses are refused, for
// everyone. The server default model stays an Owner and Admin action.
export async function exerciseModelRoles({
  dir,
  owner,
  member,
  get,
  fails,
  model,
  serverModelId,
}) {
  const memberId = (await get(member, "me.get")).member.id;
  const setRole = (role) => get(owner, "member.setRole", { memberId, role });
  await setRole("member");
  const before = (await get(owner, "aiModel.list")).default;
  const probe = {
    provider: "compatible",
    method: "api_key",
    scope: "workspace",
    baseUrl: model.baseUrl,
    apiKey: model.apiKey,
  };
  const address = {
    ...probe,
    models: [{ modelId: model.modelId, alias: "Address" }],
  };
  assert.deepEqual(await get(member, "aiModel.connect", probe), {
    models: [{ id: model.modelId, displayName: model.modelId }],
  });
  const added = await get(member, "aiModel.create", address);
  assert.equal(added.ownerId, memberId);
  for (const who of [member, owner]) {
    const metadata = { ...probe, baseUrl: "http://169.254.169.254/v1" };
    for (const [name, input] of [
      ["aiModel.connect", metadata],
      [
        "aiModel.create",
        {
          ...metadata,
          models: [{ modelId: model.modelId, alias: "Metadata" }],
        },
      ],
    ]) {
      const { code, message } = (await who.call(name, input)).value.error;
      assert.deepEqual(
        [code, message],
        ["invalid_input", "The server can't connect to this address."],
      );
    }
  }
  await fails(
    member,
    "aiModel.setWorkspaceDefault",
    { aiModelId: added.id, modelId: model.modelId },
    "forbidden",
  );
  await get(member, "aiModel.remove", { aiModelId: added.id });
  const personal = await get(member, "aiModel.create", {
    scope: "personal",
    provider: "compatible",
    method: "local_llm",
    models: [{ modelId: "device-model", alias: "Device" }],
  });
  await get(member, "aiModel.remove", { aiModelId: personal.id });

  // 04 Models Server sign-in: any member can read status of a workspace
  // subscription; management mutations stay with its creator and admins.
  assert.equal(
    (await get(member, "serverCodex.status", { aiModelId: serverModelId }))
      .state,
    "signed_in",
  );
  for (const name of [
    "serverCodex.listModels",
    "serverCodex.logout",
    "aiModel.startServerLogin",
  ])
    await fails(
      member,
      name,
      {
        aiModelId: serverModelId,
        ...(name === "aiModel.startServerLogin" ? { acceptedRisk: true } : {}),
      },
      "forbidden",
    );
  const login = await get(member, "aiModel.startServerLogin", {
    acceptedRisk: true,
  });
  assert.equal(login.state, "pending");
  await fails(
    owner,
    "serverCodex.status",
    { loginId: login.loginId },
    "not_found",
  );
  await writeFile(
    join(
      dir,
      "server-codex",
      "subscriptions",
      login.loginId,
      "credentials",
      "fixture-login",
    ),
    JSON.stringify({
      email: "member-plan@example.test",
      models: ["server-fixture"],
    }),
    { mode: 0o600 },
  );
  const end = Date.now() + 3000;
  while (
    (await get(member, "serverCodex.status", { loginId: login.loginId }))
      .state !== "signed_in"
  ) {
    assert.ok(Date.now() < end);
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.deepEqual(
    (await get(member, "aiModel.list")).serverLogins.map((l) => l.loginId),
    [login.loginId],
  );
  const subscription = await get(member, "aiModel.create", {
    scope: "workspace",
    method: "subscription",
    provider: "chatgpt",
    loginId: login.loginId,
    acceptedRisk: true,
    models: [{ modelId: "server-fixture", alias: "Member plan" }],
  });
  assert.equal(subscription.ownerId, memberId);
  assert.equal(
    (await get(member, "serverCodex.status", { aiModelId: subscription.id }))
      .accountEmail,
    "member-plan@example.test",
  );
  await fails(
    member,
    "aiModel.setWorkspaceDefault",
    { aiModelId: subscription.id, modelId: "server-fixture" },
    "forbidden",
  );

  await setRole("admin");
  try {
    const added = await get(member, "aiModel.create", address);
    await get(member, "aiModel.setWorkspaceDefault", {
      aiModelId: added.id,
      modelId: model.modelId,
    });
    assert.equal(
      (await get(owner, "aiModel.list")).default.aiModelId,
      added.id,
    );
    await get(owner, "aiModel.setWorkspaceDefault", before);
    await get(member, "aiModel.remove", { aiModelId: added.id });
  } finally {
    await setRole("member");
  }
  await get(member, "aiModel.remove", { aiModelId: subscription.id });
  assert.deepEqual((await get(owner, "aiModel.list")).default, before);
}
