// The writer holds only the fixture table. Observe the real pending SELECT, then
// release once its lock request has disappeared during the supervisor's drain.
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
const postgres = createRequire(resolve("../../packages/db/package.json"))("postgres").default;
const data = process.env.WORK_SYSTEM_DATA_DIR;
const port = Number((await readFile(join(data, "postgres/postmaster.pid"), "utf8")).split("\n")[3]);
const sql = postgres({host:"127.0.0.1", port, database:"postgres", username:"ws_sql_sandbox",
  password: await readFile(join(data, "sql-sandbox.secret"), "utf8"), max:1});
let seen = false;
try {
  await sql.begin(async tx => {
    await tx`set local role ws_sql_writer`;
    await tx`lock table public.managed_hold in access exclusive mode`;
    await writeFile(join(process.env.HOME, "held"), "");
    const end = Date.now() + 24000;
    while (Date.now() < end) {
      const [row] = await tx`select exists(select from pg_locks where relation='public.managed_hold'::regclass
        and mode='AccessShareLock' and not granted) as waiting`;
      if (seen && !row.waiting) return;
      if (!seen && row.waiting) {
        seen = true;
        await writeFile(join(process.env.HOME, "waiting"), "");
      }
      await pause(50);
    }
    throw new Error("Did not observe request and cancellation on the fixture table");
  });
} catch (error) {
  // The real postmaster can stop between the HTTP cancellation and our
  // next pg_locks poll. The parent independently requires query_cancelled,
  // a stopped PG, no remaining generation, and successful offline backups.
  if (!seen || error.code !== "57P01") throw error;
  console.log("Fixture writer observed PostgreSQL shutdown after the waiting reader");
} finally {
  await sql.end();
}
