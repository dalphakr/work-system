import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join as pathJoin } from "node:path";
export async function fixtureDatabase(workspaceDataDir: string) {
  const pid = await readFile(
    pathJoin(workspaceDataDir, "postgres", "postmaster.pid"),
    "utf8",
  );
  const password = await readFile(
    pathJoin(workspaceDataDir, "postgres.secret"),
    "utf8",
  );
  const postgres = createRequire(
    new URL("../../../packages/db/package.json", import.meta.url),
  )("postgres").default;
  return postgres({
    host: "127.0.0.1",
    port: Number(pid.split("\n")[3]),
    database: "postgres",
    username: "work_system",
    password,
    max: 1,
  });
}

// Use the same DDL guard installed by a release on the isolated test database.
export async function installRowReadGuard(
  sql: Awaited<ReturnType<typeof fixtureDatabase>>,
) {
  const source = await readFile(
    new URL("../../../packages/db/sql/release-guard.sql", import.meta.url),
    "utf8",
  );
  await sql.begin(async (tx: typeof sql) => {
    await tx`set local work_system.release='table-page-fixture'`;
    await tx.unsafe(source).simple();
  });
}
