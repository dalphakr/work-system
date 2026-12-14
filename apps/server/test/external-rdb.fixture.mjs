import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@work-system/db/connection";

// Creates its own loopback cluster and random credentials. Supply writer or reader
// only to the disposable app under test; always call close() in fixture teardown.
export async function openExternalRdbFixture(existing) {
  const dir = existing?.dir ?? (await mkdtemp(join(tmpdir(), "external-rdb-")));
  let host, warehouse;
  async function close() {
    try {
      await warehouse?.end();
    } finally {
      try {
        if (!existing) await host?.close();
      } finally {
        if (!existing) await rm(dir, { recursive: true, force: true });
      }
    }
  }
  try {
    host = existing?.host ?? (await openDatabase(dir));
    const pg = host.db.$client;
    const [{ port }] = await pg`select inet_server_port() port`;
    const password = randomBytes(18).toString("hex");
    const writer = {
      host: "127.0.0.1",
      port,
      database: "warehouse",
      user: "qa_writer",
      password,
      sslMode: "disable",
    };
    const reader = { ...writer, user: "qa_reader" };
    await pg.unsafe(`create role qa_writer login password '${password}'`);
    await pg.unsafe(`create role qa_reader login password '${password}'`);
    await pg`create database warehouse owner qa_writer`;
    const postgres = createRequire(
      import.meta.resolve("@work-system/db/connection"),
    )("postgres").default;
    warehouse = postgres({
      ...writer,
      password: await readFile(join(dir, "postgres.secret"), "utf8"),
      user: "work_system",
      ssl: false,
      onnotice: () => {},
    });
    await warehouse`revoke create on schema public from public`;
    await warehouse`create schema sales authorization qa_writer`;
    // Building the primary key scans even the empty table. Publish the setup
    // backend's counters at commit, before EV-07 measures document reads.
    await warehouse.begin(async (tx) => {
      await tx`create table sales.orders(id int primary key, label text)`;
      await tx`insert into sales.orders values (1,'first'),(2,null),(3,'last')`;
      await tx`select pg_catalog.pg_stat_force_next_flush()`;
    });
    await warehouse`alter table sales.orders owner to qa_writer`;
    await warehouse`grant usage on schema sales to qa_reader`;
    await warehouse`grant select on sales.orders to qa_reader`;
    const enableTls = async () => {
      // Enable TLS on this disposable cluster. Keep the test key in its removed profile.
      const key = join(dir, "postgres", "server.key"),
        cert = join(dir, "postgres", "server.crt");
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-days",
          "1",
          "-subj",
          "/CN=localhost",
          "-keyout",
          key,
          "-out",
          cert,
        ],
        { stdio: "ignore" },
      );
      await chmod(key, 0o600);
      await pg.unsafe("alter system set ssl = on");
      await pg`select pg_reload_conf()`;
      for (let attempt = 0; attempt < 50; attempt++) {
        if ((await pg`show ssl`)[0].ssl === "on") break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    return { host, dir, warehouse, writer, reader, enableTls, close };
  } catch (error) {
    await close();
    throw error;
  }
}
