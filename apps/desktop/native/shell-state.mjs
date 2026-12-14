import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { legacyShell } from "./legacy-shell.mjs";
import { remoteCommand } from "./registrations.mjs";

function file(origin, slot) {
  const directory = process.env.WORK_SYSTEM_DESKTOP_STATE_DIR;
  return (
    directory &&
    join(
      directory,
      createHash("sha256")
        .update(JSON.stringify([origin, slot]))
        .digest("hex") + ".json",
    )
  );
}
async function keyFor(origin, cookie) {
  const me = await remoteCommand(origin, cookie, "me.get");
  if (!me.workspace?.id || !me.member?.id)
    throw Error("Missing shell identity");
  return (
    "work-system:shell:v1:" + JSON.stringify([me.workspace.id, me.member.id])
  );
}
export async function saveShell(
  origin,
  slot,
  cookie,
  shells,
  record,
  required = false,
) {
  const path = file(origin, slot);
  if (!shells || !Object.keys(shells).length) return;
  if (!cookie) {
    if (required && record?.cookie)
      throw Error("Workspace session changed before saving tabs.");
    return;
  }
  if (!path) {
    if (required) throw Error("Shell storage unavailable.");
    return;
  }
  const key =
    record &&
    record.origin === origin &&
    record.slot === slot &&
    record.cookie === cookie
      ? "work-system:shell:v1:" +
        JSON.stringify([record.workspaceId, record.memberId])
      : await keyFor(origin, cookie).catch(() => null);
  const value = key && shells[key];
  if (typeof value !== "string") {
    if (required)
      throw Error("Could not verify the outgoing workspace layout.");
    return;
  }
  await writeRecord(path, { key, value });
}
async function writeRecord(path, record, createOnly = false) {
  await mkdir(dirname(path), { mode: 0o700, recursive: true });
  const temp = path + "." + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(record), {
      mode: 0o600,
      flag: "wx",
    });
    if (createOnly) await link(temp, path);
    else await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}
async function readRecord(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

export async function restoreShell(origin, slot, cookie, legacyStorage) {
  const path = file(origin, slot);
  if (!path || !cookie) return null;
  try {
    let record = await readRecord(path);
    if (record === undefined && !(slot === "legacy" && legacyStorage))
      return null;
    const key = await keyFor(origin, cookie);
    if (record === undefined) {
      const imported = await legacyShell(key, legacyStorage);
      if (!imported) return null;
      try {
        await writeRecord(path, imported, true);
        return imported;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      record = await readRecord(path);
    }
    if (record?.key === key && typeof record.value === "string") return record;
  } catch {}
  return null;
}
export async function removeShell(origin, slot) {
  const path = file(origin, slot);
  if (!path) return;
  if (slot === "legacy") await writeRecord(path, {});
  else await rm(path, { force: true });
}

/**
 * Phase 1 of A-63 shell migration: copies the confirmed owner's saved shell layout
 * to the target origin while leaving the original shell file untouched.
 */
export async function copyShellForMigration(
  oldOrigin,
  newOrigin,
  slot,
  workspaceId,
  memberId,
  legacyStorage,
) {
  const sourcePath = file(oldOrigin, slot);
  const targetPath = file(newOrigin, slot);
  if (!sourcePath || !targetPath) return { copied: false };
  const expectedKey =
    "work-system:shell:v1:" + JSON.stringify([workspaceId, memberId]);
  let record = await readRecord(sourcePath);
  if (record === undefined && slot === "legacy" && legacyStorage) {
    record = await legacyShell(expectedKey, legacyStorage);
  }
  if (record?.key !== expectedKey || typeof record.value !== "string") {
    return { copied: false };
  }
  await writeRecord(targetPath, { key: expectedKey, value: record.value });
  return { copied: true };
}

export async function removeStagedShell(newOrigin, slot) {
  const path = file(newOrigin, slot);
  if (!path) return;
  await rm(path, { force: true });
}
