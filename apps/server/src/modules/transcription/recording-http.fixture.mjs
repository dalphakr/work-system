import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@work-system/db/connection";
import { listenToCommands } from "../../../test/command-http.fixture.mjs";
import { makeRegistry } from "../../commands.ts";
import { authSecret } from "../../secret-key.ts";

// Exercise the production command dispatcher with a fresh registry and isolated Postgres.
export async function recordingServer(t) {
  const dir = await mkdtemp(join(tmpdir(), "ws-recording-http-"));
  const before = process.env.WORK_SYSTEM_DATA_DIR;
  process.env.WORK_SYSTEM_DATA_DIR = dir;
  const { db, close } = await openDatabase(dir);
  let stop;
  t.after(async () => {
    await stop?.();
    await close();
    if (before === undefined) delete process.env.WORK_SYSTEM_DATA_DIR;
    else process.env.WORK_SYSTEM_DATA_DIR = before;
    await rm(dir, { recursive: true, force: true });
  });
  const launch = async () =>
    listenToCommands(
      {
        after: (fn) => {
          stop = fn;
        },
      },
      db,
      makeRegistry(),
      await authSecret(),
    );
  let host = await launch();
  const login = { email: "host@example.test", password: randomUUID() };
  function device() {
    let cookie = "";
    return async (name, input = {}, signal) => {
      const response = await fetch(`${host.origin}/api/commands/${name}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(input),
        signal,
      });
      const set = response.headers
        .getSetCookie()
        .find((s) => s.includes("session_token="));
      if (set) cookie = set.split(";")[0];
      const result = await response.json();
      if (!response.ok)
        throw Object.assign(new Error(result.error.message), result.error);
      return result;
    };
  }
  const owner = device();
  const { workspace, member } = await owner("setup.createOwner", {
    workspaceName: "Private recordings",
    name: "Owner",
    ...login,
  });
  return {
    db,
    owner,
    member,
    workspace,
    login,
    device,
    beforeNextCommand: (name, intercept) =>
      host.beforeNextCommand(name, intercept),
    async restart() {
      await stop();
      stop = undefined;
      host = await launch();
    },
  };
}
