#!/bin/bash
# Exercise only fresh throwaway clusters on an isolated Unix socket.
set -euo pipefail
if [ "$#" -ne 3 ]; then
  echo "Usage: $0 PREVIOUS_NATIVE CURRENT_NATIVE PG18_TOOLS" >&2
  exit 2
fi
previous=$1
current=$2
tools=$3
umask 077
root=$(mktemp -d "${TMPDIR:-/tmp}/ws-pg.XXXXXX")
socket=$(mktemp -d /private/tmp/ws-sock.XXXXXX)
running=
finish() {
  if [ -n "$running" ]; then
    "$running/bin/pg_ctl" -D "$PGDATA" -m fast -w stop || return 1
  fi
  rm -r "$root" "$socket"
}
trap finish EXIT
unset PGSERVICE PGSERVICEFILE PGHOSTADDR PGPASSFILE PGOPTIONS PGPASSWORD
export PGHOST="$socket" PGPORT=5432 PGCLIENTENCODING=UTF8 PGUSER=verifier PGDATABASE=postgres
for binary in "$previous/bin/postgres" "$current/bin/postgres" "$tools/pg_dump" "$tools/pg_restore"; do
  "$binary" --version | grep -F '18.7'
done
sql() { "$tools/psql" -X -v ON_ERROR_STOP=on -A -t "$@"; }
init() {
  "$1/bin/initdb" -U "$PGUSER" -D "$PGDATA" -A trust --encoding=UTF8 --no-locale > "$root/init.log"
  printf "listen_addresses = ''\nunix_socket_directories = '%s'\n" "$socket" >> "$PGDATA/postgresql.conf"
}
start() {
  running=$1
  "$1/bin/pg_ctl" -D "$PGDATA" -l "$root/server.log" -w start || { tail "$root/server.log"; exit 1; }
}
stop() {
  "$running/bin/pg_ctl" -D "$PGDATA" -m fast -w stop
  running=
}
check() {
  test "$(sql -c "SELECT id, label, (xpath('/r/v/text()', body))[1]::text FROM sample")" = '1|한글 English ✨ 日本語 😀|검증'
  test "$(sql -c 'SELECT length(uuid_generate_v4()::text),length(uuid_generate_v1()::text)')" = '36|36'
  test "$(sql -c "SELECT xml_is_well_formed_document('<test>안녕</test>'), convert_from(convert_to('한글','EUC_KR'),'EUC_KR')")" = 't|한글'
}
export PGDATA="$root/old"
init "$previous"
start "$previous"
sql <<'SQL'
CREATE EXTENSION "uuid-ossp";
CREATE TABLE sample (id integer PRIMARY KEY, label text NOT NULL, body xml);
INSERT INTO sample VALUES (1,'한글 English ✨ 日本語 😀',XMLPARSE(DOCUMENT '<r><v>검증</v></r>'));
SQL
stop
cp -R "$PGDATA" "$root/upgrade"
export PGDATA="$root/upgrade"
start "$current"
check
sql -c 'ALTER TABLE sample ADD COLUMN migrated integer DEFAULT 42 NOT NULL;'
"$tools/pg_dump" -Fc -f "$root/backup.dump"
stop
start "$current"
check
stop
export PGDATA="$root/fresh"
init "$current"
start "$current"
"$tools/pg_restore" --exit-on-error --dbname=postgres "$root/backup.dump"
check
test "$(sql -c 'SELECT migrated FROM sample')" = 42
stop
echo "18.7 upgrade copy, restart, XML/XPath, UUID, multilingual SQL, fresh initialization and restore passed"
