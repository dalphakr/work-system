import assert from "node:assert/strict";

// The workspace Owner performs account changes and is deliberately outside all private databases.
export async function exerciseExternalSuccession({
  invoke,
  origin,
  connection,
  owner,
  operator,
  member,
  admin,
  later,
}) {
  const connect = async (name, visibility = "private") =>
    (
      await invoke(owner, "rdb.connect", {
        name,
        display_name: name,
        visibility,
        connection,
        included_schemas: ["sales"],
      })
    ).rdbId;
  const invite = (rdbId, who) =>
    invoke(owner, "rdb.addMembers", { rdbId, memberIds: [who.id] });
  const promote = (rdbId, who) =>
    invoke(owner, "rdb.setMemberRole", {
      rdbId,
      memberId: who.id,
      role: "admin",
    });
  const role = async (who, rdbId) =>
    (await invoke(who, "rdb.get", { rdbId })).my_role;
  const chosen = await connect("succession_admin");
  await invite(chosen, member);
  await invite(chosen, admin);
  await invite(chosen, later);
  // Promotion order must not override the join order.
  await promote(chosen, later);
  await promote(chosen, admin);
  const fromMembers = await connect("succession_member");
  await invite(fromMembers, member);
  await invite(fromMembers, admin);
  const empty = await connect("succession_empty");
  const pub = await connect("succession_public", "public");
  const archived = await connect("succession_archived");
  await invite(archived, member);
  await invoke(owner, "rdb.disconnect", { rdbId: archived });

  await invoke(operator, "member.deactivate", { memberId: owner.id });
  assert.equal(await role(admin, chosen), "owner");
  assert.equal(await role(later, chosen), "admin");
  assert.equal(await role(member, fromMembers), "owner");
  const stored = await invoke(member, "rdb.get", { rdbId: archived });
  assert.equal(stored.status, "archived");
  assert.equal(stored.my_role, "owner");
  await assert.rejects(role(operator, empty), { code: "not_found" });
  await assert.rejects(role(operator, chosen), { code: "not_found" });
  assert.equal(await role(operator, pub), null);
  const entrants = [member, admin];
  const joined = await Promise.all(
    entrants.map((who) => invoke(who, "rdb.join", { rdbId: pub })),
  );
  assert.deepEqual(joined.map((r) => r.my_role).sort(), ["member", "owner"]);
  for (const [i, who] of entrants.entries())
    assert.equal(await role(who, pub), joined[i].my_role);

  await invoke(operator, "member.reactivate", { memberId: owner.id });
  const back = await owner.signInAgain(origin);
  assert.equal(await role(back, empty), "owner");
  for (const rdbId of [chosen, fromMembers, pub])
    assert.equal(await role(back, rdbId), "member");
  await assert.rejects(invoke(back, "rdb.disconnect", { rdbId: chosen }), {
    code: "forbidden",
  });
  await invoke(member, "rdb.reconnect", { rdbId: archived });
  assert.equal(
    (
      await invoke(member, "table.rows", {
        rdb: archived,
        schema: "sales",
        table: "orders",
        limit: 1,
      })
    ).rows.length,
    1,
  );

  const { rdbId: race } = await invoke(back, "rdb.connect", {
    name: "succession_concurrent",
    display_name: "Concurrent",
    visibility: "private",
    connection,
    included_schemas: ["sales"],
  });
  await invoke(back, "rdb.addMembers", {
    rdbId: race,
    memberIds: [member.id, admin.id],
  });
  await invoke(back, "rdb.setMemberRole", {
    rdbId: race,
    memberId: admin.id,
    role: "admin",
  });
  await Promise.all(
    [back, admin].map((who) =>
      invoke(operator, "member.deactivate", { memberId: who.id }),
    ),
  );
  assert.equal(await role(member, race), "owner");
  assert.equal(
    (await invoke(member, "rdb.get", { rdbId: race })).member_count,
    1,
  );
}
