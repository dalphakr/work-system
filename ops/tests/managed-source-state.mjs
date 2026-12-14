// Independent read of the original cluster, before and after the HTTP preview.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
const postgres = createRequire(resolve("../../packages/db/package.json"))("postgres").default;
const data = process.env.WORK_SYSTEM_DATA_DIR;
const port = Number((await readFile(join(data, "postgres/postmaster.pid"), "utf8")).split("\n")[3]);
const sql = postgres({ host: "127.0.0.1", port, database: "postgres", username: "ws_sql_sandbox",
  password: await readFile(join(data, "sql-sandbox.secret"), "utf8"), max: 1 });
try {
  console.log(JSON.stringify(await sql.begin(async tx => {
    await tx`set local role ws_sql_writer`;
    const rows = await tx`select id::text, name from public.qa_people order by id`;
    const [sequence] = await tx`select last_value::text, is_called from public.qa_people_id_seq`;
    return {rows, sequence};
  })));
} finally {
  await sql.end();
}
