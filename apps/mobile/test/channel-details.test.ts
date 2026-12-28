import assert from "node:assert/strict";
import test from "node:test";
import {
  canAdd,
  canLeave,
  canUnarchive,
  onlyArchived,
} from "../src/channel-details.ts";

const workspace = {
  type: "workspace",
  projectId: null,
  archived: true,
} as const;
const project = { type: "project", projectId: "A", archived: false } as const;

test("Home and Browse distinguish an empty membership from an archived directory in the current scope", () => {
  const rows = [
    workspace,
    project,
    { ...project, projectId: "B", archived: true },
  ];
  assert.equal(onlyArchived(rows, "workspace"), true);
  assert.equal(onlyArchived(rows, "all"), false);
  assert.equal(onlyArchived(rows, { projectId: "A" }), false);
  assert.equal(onlyArchived(rows, { projectId: "B" }), true);
  assert.equal(onlyArchived(rows, { projectId: "C" }), false);
  const active = { ...workspace, archived: false, joined: false };
  assert.equal(onlyArchived([...rows, active], "workspace"), false);
});

test("A missing or empty directory gives no reason to suggest archived channels", () => {
  assert.equal(onlyArchived(undefined, "workspace"), false);
  assert.equal(onlyArchived([], "all"), false);
  assert.equal(onlyArchived([project], "workspace"), false);
  assert.equal(onlyArchived([{ ...workspace, type: "file" }], "all"), false);
});

test("Only explicit management rights allow unarchiving, independently of participation", () => {
  for (const type of ["workspace", "project"] as const) {
    const room = { type, archived: true, joined: false, canPost: false };
    assert.equal(canUnarchive(room), false);
    assert.equal(canUnarchive({ ...room, canManage: false }), false);
    assert.equal(canUnarchive({ ...room, canManage: true }), true);
    assert.equal(
      canUnarchive({ ...room, canManage: true, archived: false }),
      false,
    );
    assert.equal(canLeave(room), false);
    assert.equal(canLeave({ ...room, joined: true }), true);
    assert.equal(canAdd({ ...room, joined: true, canPost: true }), false);
    assert.equal(canAdd({ ...room, archived: false, joined: true }), false);
    assert.equal(
      canAdd({ ...room, archived: false, joined: true, canPost: true }),
      true,
    );
  }
});

test("Group chat membership stays separate from channel management and discussion readers", () => {
  const group = {
    type: "group_dm",
    joined: true,
    canPost: true,
    archived: false,
  } as const;
  assert.equal(canAdd(group), true);
  assert.equal(canLeave(group), true);
  assert.equal(canLeave({ ...group, archived: true }), false);
  assert.equal(
    canUnarchive({ ...group, archived: true, canManage: true }),
    false,
  );
  for (const type of [
    "dm",
    "self",
    "file",
    "rdb",
    "schema",
    "table",
    "metric_view",
  ] as const) {
    assert.equal(canAdd({ ...group, type }), false);
    assert.equal(canLeave({ ...group, type }), false);
    assert.equal(
      canUnarchive({ type, archived: true, canManage: true }),
      false,
    );
  }
});
