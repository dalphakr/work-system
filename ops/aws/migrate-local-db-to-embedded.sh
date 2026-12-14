#!/bin/bash
# Moves an EC2 install from the legacy local-db postgres container into the server image's
# embedded PostgreSQL under /data/postgres (ops/aws/README.md §7). Run as root on the instance
# after the stack uses the current template. The legacy data directory is kept, renamed.
set -euo pipefail
cd /opt/work-system
D=/mnt/work-system-data
TS=$(date -u +%Y%m%dT%H%M%SZ)
BK=$D/backups/local-db-$TS
IMG=$(sed -n 's/^WORK_SYSTEM_IMAGE=//p' .env | tr -d '"')
test -d $D/postgres/pgdata || { echo "No legacy local-db data in $D/postgres/pgdata."; exit 1; }
test ! -e $D/server/postgres/PG_VERSION || { echo "$D/server/postgres already holds a cluster."; exit 1; }
grep -q 'postgres/pgdata' /opt/work-system/bootstrap.sh || { echo "Update the stack to the current template first."; exit 1; }
if grep -q '^DATABASE_URL=.*@postgres:5432/' .env; then :; elif grep -q '^DATABASE_URL=.' .env; then
  echo "This install uses an external DATABASE_URL."; exit 1
fi

echo "image $IMG, backup $BK"
trap 'echo "Migration stopped. $D/postgres is unchanged. Run: docker rm -f ws-migrate; mv $D/server/postgres $BK/embedded-partial; then run this script again."' ERR
systemctl stop work-system
docker compose --profile local-db up -d --wait postgres
mkdir -p $BK && chmod 700 $BK
docker compose exec -T postgres pg_dump -Fc -U work_system -d work_system > $BK/work_system.dump
docker compose exec -T postgres pg_dumpall -U work_system --roles-only > $BK/roles.sql
docker compose --profile local-db stop postgres
docker compose --profile local-db rm -f postgres >/dev/null
# The embedded cluster creates work_system itself and keeps its own password.
grep -v -E '^(CREATE|ALTER) ROLE work_system( |;)' $BK/roles.sql > $BK/roles-restore.sql
chown -R 1000:1000 $BK

# Starts the embedded cluster the same way the server does and creates the installation secrets.
cat > $BK/start-embedded.mjs <<'JS'
import EmbeddedPostgres from "embedded-postgres";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
for (const name of ["postgres.secret", "sql-sandbox.secret", "anchor-cleanup.secret"]) {
  const path = "/data/" + name;
  if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" });
}
const cluster = new EmbeddedPostgres({
  databaseDir: "/data/postgres", port: 5432, user: "work_system",
  password: readFileSync("/data/postgres.secret", "utf8"), authMethod: "scram-sha-256", persistent: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
  postgresFlags: ["-h", "127.0.0.1", "-c", "unix_socket_directories="],
  onLog: () => {},
});
if (!existsSync("/data/postgres/PG_VERSION")) await cluster.initialise();
await cluster.start();
console.log("EMBEDDED_READY");
process.on("SIGTERM", async () => { await cluster.stop(); console.log("EMBEDDED_STOPPED"); process.exit(0); });
setInterval(() => {}, 1 << 30);
JS

# Restored roles keep their legacy passwords and the server skips roles that already exist, so
# set the passwords the embedded server reads from /data and reapply the database-level grants
# that a restore into the "postgres" database does not carry over. Roles the legacy install never
# created are left to the server, which creates them with these passwords on start.
cat > $BK/fix-roles.mjs <<'JS'
import { readFileSync } from "node:fs";
import postgres from "postgres";
const read = (name) => readFileSync("/data/" + name, "utf8").trim();
const admin = postgres({ host: "127.0.0.1", port: 5432, database: "postgres", username: "work_system", password: read("postgres.secret"), onnotice: () => {} });
const passwords = { ws_sql_sandbox: read("sql-sandbox.secret"), ws_anchor_cleanup: read("anchor-cleanup.secret") };
const grants = readFileSync("/app/packages/db/sql/user-sql-roles.sql", "utf8")
  .split("\n").filter((line) => !line.startsWith("CREATE ROLE ")).join("\n");
const existing = new Set((await admin`select rolname from pg_catalog.pg_roles`).map((row) => row.rolname));
const restored = Object.entries(passwords).filter(([role]) => existing.has(role));
await admin.begin(async (tx) => {
  await tx.unsafe("set local work_system.release = 'dba-install'");
  if (existing.has("ws_sql_reader")) await tx.unsafe(grants).simple();
  for (const [role, password] of restored) {
    if (!/^[a-f0-9]{64}$/.test(password)) throw new Error("Unexpected secret format for " + role);
    await tx.unsafe("alter role " + role + " password '" + password + "'");
  }
});
for (const [role, password] of restored) {
  const login = postgres({ host: "127.0.0.1", port: 5432, database: "postgres", username: role, password, max: 1 });
  await login.unsafe("select 1");
  await login.end();
  console.log("LOGIN_OK " + role);
}
await admin.end();
JS

docker rm -f ws-migrate >/dev/null 2>&1 || true
# Mounted next to packages/db so the image's embedded-postgres and postgres modules resolve.
docker run -d --name ws-migrate --user 1000:1000 -v $D/server:/data -w /app/packages/db \
  -v $BK/start-embedded.mjs:/app/packages/db/.start-embedded.mjs:ro \
  -v $BK/fix-roles.mjs:/app/packages/db/.fix-roles.mjs:ro \
  --entrypoint node "$IMG" .start-embedded.mjs >/dev/null
for _ in $(seq 60); do docker logs ws-migrate 2>&1 | grep -q EMBEDDED_READY && break; sleep 2; done
docker logs ws-migrate 2>&1 | grep -q EMBEDDED_READY || { docker logs ws-migrate 2>&1 | tail -20; exit 1; }

printf 'PGPASSWORD=%s\n' "$(cat $D/server/postgres.secret)" > $BK/restore.env
chmod 600 $BK/restore.env
docker run --rm --network container:ws-migrate --env-file $BK/restore.env -v $BK:/bk:ro postgres:18 sh -c '
  psql -h 127.0.0.1 -U work_system -d postgres -X -q -v ON_ERROR_STOP=0 -f /bk/roles-restore.sql
  pg_restore -h 127.0.0.1 -U work_system -d postgres --exit-on-error /bk/work_system.dump'
unlink $BK/restore.env
docker exec ws-migrate node .fix-roles.mjs
docker stop -t 60 ws-migrate >/dev/null
docker rm ws-migrate >/dev/null
test ! -e $D/server/postgres/postmaster.pid || { echo "Embedded cluster did not stop cleanly."; exit 1; }

mv $D/postgres $D/postgres.legacy-$TS
/opt/work-system/bootstrap.sh
echo "Migrated. Legacy data: $D/postgres.legacy-$TS, dump: $BK"
