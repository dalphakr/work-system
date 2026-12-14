import assert from "node:assert/strict";
import { mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openDatabase } from "../src/connection.ts";
import {
  generationWriteOverlay,
  openWriteOverlay,
} from "../src/write-overlay.ts";

test("an isolated writer computes row edits without spending the source identity", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-overlay-source-"));
  let source, overlay;
  t.after(async () => {
    try {
      await overlay?.close();
      await source?.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  source = await openDatabase(dir);
  overlay = await openWriteOverlay();
  const admin = source.db.$client;
  const createTable = (db) => db`create table public.contacts
    (id integer generated always as identity primary key, name text not null unique)`;
  await createTable(admin);
  await admin`insert into public.contacts(name) values ('Before')`;
  // Deliberately leave a gap. MAX(id) is not a sequence snapshot.
  await admin`select nextval('public.contacts_id_seq')`;
  const snapshot = async () => ({
    rows: Array.from(
      await admin`select id,name from public.contacts order by id`,
    ),
    sequence: (
      await admin`select last_value::text, is_called from public.contacts_id_seq`
    )[0],
  });
  const before = await snapshot();
  const stage = async (conn) => {
    const [identity] = await conn`select session_user, current_user,
      to_regclass('work_system_internal.ws_user') as internal, to_regclass('public.contacts') as previous`;
    assert.deepEqual(identity, {
      session_user: "ws_sql_sandbox",
      current_user: "ws_sql_writer",
      internal: null,
      previous: null,
    });
    await createTable(conn);
    for (const row of before.rows)
      await conn`insert into public.contacts(id,name) overriding system value values (${row.id},${row.name})`;
    await conn`select setval('public.contacts_id_seq',${before.sequence.last_value},${before.sequence.is_called})`;
  };
  const change = await overlay.preview(async (conn) => {
    await stage(conn);
    const [edited] =
      await conn`update public.contacts set name='After' where id=1 and name='Before' returning id,name`;
    const [added] =
      await conn`insert into public.contacts(name) values ('Added') returning id,name`;
    return { edited, added };
  });
  assert.deepEqual(change, {
    edited: { id: 1, name: "After" },
    added: { id: 3, name: "Added" },
  });
  await assert.rejects(
    overlay.preview(async (conn) => {
      await stage(conn);
      await conn`insert into public.contacts(name) values ('Before')`;
    }),
    { code: "23505" },
  );
  assert.deepEqual(await snapshot(), before);
  const clean = await overlay.preview(
    (conn) => conn`select to_regclass('public.contacts') as relation`,
  );
  assert.equal(clean[0].relation, null);
  assert.equal(
    (
      await admin`insert into public.contacts(name) values ('Original') returning id`
    )[0].id,
    3,
  );
});

test("a clean first-open failure can retry; simultaneous previews share the attempt", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-overlay-retry-"));
  const overlay = generationWriteOverlay(dir);
  t.after(async () => {
    await overlay.close();
    await rm(dir, { recursive: true, force: true });
  });
  const listen = t.mock.method(Server.prototype, "listen", function () {
    queueMicrotask(() => this.emit("error", Error("fixture port unavailable")));
    return this;
  });
  const select = (sql) => sql`select current_user as role`;
  const attempts = await Promise.allSettled([
    overlay.preview(select),
    overlay.preview(select),
  ]);
  assert.equal(listen.mock.callCount(), 1);
  assert.ok(
    attempts.every(
      (r) =>
        r.status === "rejected" &&
        r.reason.message === "fixture port unavailable",
    ),
  );
  listen.mock.restore();
  assert.equal((await overlay.preview(select))[0].role, "ws_sql_writer");
});

test("close during the first open seals the generation even when cleanup succeeds", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-overlay-seal-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const failed of [true, false]) {
    const overlay = generationWriteOverlay(dir);
    const listen =
      failed &&
      t.mock.method(Server.prototype, "listen", function () {
        queueMicrotask(() =>
          this.emit("error", Error("fixture port unavailable")),
        );
        return this;
      });
    const calculate = t.mock.fn();
    const first = assert.rejects(
      overlay.preview(calculate),
      failed ? /port unavailable/ : /closed/,
    );
    const second = assert.rejects(
      overlay.preview(calculate),
      failed ? /port unavailable/ : /closed/,
    );
    await Promise.all([first, second, overlay.close(), overlay.close()]);
    if (listen) listen.mock.restore();
    await assert.rejects(overlay.preview(calculate), /closed/);
    assert.equal(calculate.mock.callCount(), 0);
    assert.deepEqual(await readdir(dir), []);
  }
});

test("unconfirmed startup cleanup leaves a failed generation closed to new attempts", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-overlay-uncertain-"));
  const overlay = generationWriteOverlay(dir);
  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const retained = dir + "-retained";
  t.after(async () => {
    await rm(retained, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  });
  const initialise = t.mock.method(
    EmbeddedPostgres.prototype,
    "initialise",
    async () => {
      await rename(dir, retained);
      await writeFile(dir, "unavailable parent directory");
      throw Error("startup failed");
    },
  );
  for (let i = 0; i < 2; i++)
    await assert.rejects(
      overlay.preview(() => {}),
      /confirm overlay shutdown/,
    );
  await assert.rejects(overlay.close(), /confirm overlay shutdown/);
  assert.equal(initialise.mock.callCount(), 1);
});
