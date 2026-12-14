import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { localCustomFileSqlite } from "@work-system/protocol/plugins";
import type { z } from "zod";
import { LocalError } from "../http.ts";
import { trackSqliteConnection } from "../sqlite-connections.ts";
import {
  fileStamp,
  forbidden,
  openRegular,
  type PluginFileScope,
  resourceRequest,
} from "./file-scope.ts";
import type { Target } from "./file-transaction.ts";
import { readPinned } from "./pinned-view.ts";

type Request = z.output<typeof localCustomFileSqlite>;
type Statement = { sql: string; params: unknown };

const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "ascii");
// One call must finish within the 60 seconds a frame waits without progress
// (07 CF-23, PX-05).
const TIME_LIMIT = 60_000;
const invalid = (message: string) =>
  new LocalError("invalid_input", message, 400);
const readOnly = () =>
  new LocalError("read_only", "This file is read-only.", 403);

type Token = { word?: string; semicolon?: boolean; anonymous?: boolean };
// Splits SQL text into words, `?` parameters and top-level semicolons. Strings,
// quoted identifiers and comments never produce a word or a semicolon.
function tokens(sql: string) {
  const result: { token: Token; end: number }[] = [];
  let i = 0;
  const closeQuote = (quote: string, close = quote) => {
    i++;
    while (i < sql.length) {
      if (sql[i] === close) {
        if (close === quote && sql[i + 1] === quote) i += 2;
        else return void i++;
      } else i++;
    }
    throw invalid("The SQL has an unterminated quote.");
  };
  while (i < sql.length) {
    const c = sql[i] ?? "";
    if (/\s/.test(c)) i++;
    else if (c === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i);
      i = end < 0 ? sql.length : end + 1;
    } else if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end < 0 ? sql.length : end + 2;
    } else if (c === "'" || c === '"' || c === "`") closeQuote(c);
    else if (c === "[") closeQuote("[", "]");
    else if (c === ";") {
      i++;
      result.push({ token: { semicolon: true }, end: i });
    } else if (c === "?") {
      i++;
      const digits = /^\d*/.exec(sql.slice(i))?.[0] ?? "";
      i += digits.length;
      result.push({ token: { anonymous: !digits }, end: i });
    } else if (/[A-Za-z_]/.test(c)) {
      const word = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(sql.slice(i))?.[0] ?? c;
      i += word.length;
      result.push({ token: { word: word.toUpperCase() }, end: i });
    } else if (/[:@$]/.test(c) && /[A-Za-z0-9_]/.test(sql[i + 1] ?? "")) {
      // A named parameter is not a keyword.
      i += 1 + (/^[A-Za-z0-9_$]*/.exec(sql.slice(i + 1))?.[0].length ?? 0);
    } else i++;
  }
  return result;
}

const control = new Set([
  "BEGIN",
  "COMMIT",
  "END",
  "ROLLBACK",
  "SAVEPOINT",
  "RELEASE",
]);
// 07 CF-23: statements run one by one. ATTACH and VACUUM INTO would reach a
// file outside the frame's custom file, and transaction control would break
// the single transaction of sqlite.exec.
export function splitStatements(sql: string, exec: boolean) {
  const statements: { sql: string; anonymous: number }[] = [];
  let start = 0;
  let words: string[] = [];
  let anonymous = 0;
  let depth = 0;
  const finish = (end: number) => {
    const text = sql.slice(start, end).trim();
    start = end;
    const [first] = words;
    if (first) {
      if (words.includes("ATTACH")) throw invalid("ATTACH isn't allowed.");
      if (first === "VACUUM" && words.includes("INTO"))
        throw invalid("VACUUM INTO isn't allowed.");
      if (exec && control.has(first))
        throw invalid("sqlite.exec already runs in one transaction.");
      statements.push({ sql: text, anonymous });
    }
    words = [];
    anonymous = 0;
    depth = 0;
  };
  for (const { token, end } of tokens(sql)) {
    if (token.semicolon) {
      if (depth === 0) finish(end);
      continue;
    }
    if (token.anonymous) anonymous++;
    if (!token.word) continue;
    words.push(token.word);
    // A trigger body holds its own semicolons between BEGIN and END.
    if (words.includes("TRIGGER") && words[0] === "CREATE") {
      if (token.word === "BEGIN" || token.word === "CASE") depth++;
      else if (token.word === "END" && depth > 0) depth--;
    }
  }
  finish(sql.length);
  if (!statements.length) throw invalid("Enter a SQL statement.");
  return statements;
}

function bind(
  statements: { sql: string; anonymous: number }[],
  params: Request["params"],
): Statement[] {
  if (!Array.isArray(params))
    return statements.map(({ sql }) => ({ sql, params: params ?? {} }));
  let next = 0;
  const bound = statements.map(({ sql, anonymous }) => {
    const slice = params.slice(next, next + anonymous);
    next += anonymous;
    return { sql, params: slice };
  });
  if (statements.length > 1 && next !== params.length)
    throw invalid("The parameters don't match the statements.");
  return bound;
}

// Runs in a separate Node process so a statement that runs too long can be
// stopped. Killing the process ends its connection, and SQLite rolls back an
// unfinished transaction from the journal on the next open.
const worker = String.raw`
import { DatabaseSync } from "node:sqlite";
let input = "";
for await (const chunk of process.stdin) input += chunk;
const request = JSON.parse(input);
const value = (v) =>
  v && typeof v === "object" && v.type === "blob"
    ? Buffer.from(v.base64, "base64")
    : typeof v === "boolean" ? Number(v) : v;
const out = (v) =>
  v instanceof Uint8Array
    ? { type: "blob", base64: Buffer.from(v).toString("base64") }
    : typeof v === "bigint" ? Number(v) : v;
const args = (params) =>
  Array.isArray(params)
    ? params.map(value)
    : [Object.fromEntries(Object.entries(params).map(([k, v]) => [k, value(v)]))];
let db;
try {
  // Extension loading stays off: node:sqlite opens with it disabled.
  db = new DatabaseSync(request.file, { readOnly: request.readOnly, timeout: 5000 });
  let result;
  if (request.readOnly) {
    const [only] = request.statements;
    const statement = db.prepare(only.sql);
    statement.setAllowUnknownNamedParameters(true);
    statement.setReturnArrays(true);
    const columns = statement.columns().map((c) => c.name);
    const rows = statement.all(...args(only.params)).map((row) => row.map(out));
    result = { columns, rows };
  } else {
    let changes = 0;
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const item of request.statements) {
        const statement = db.prepare(item.sql);
        statement.setAllowUnknownNamedParameters(true);
        changes += Number(statement.run(...args(item.params)).changes);
      }
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction !== false) {
        try { db.exec("ROLLBACK"); } catch {}
      }
      throw error;
    }
    result = { changes };
  }
  process.stdout.write(JSON.stringify({ ok: true, result }));
} catch (error) {
  process.stdout.write(JSON.stringify({
    ok: false,
    sqlite: !!error && typeof error === "object" && "errcode" in error,
    busy: !!error && typeof error === "object" && (error.errcode === 5 || error.errcode === 6),
    message: error instanceof Error ? error.message : String(error),
  }));
} finally {
  db?.close();
}
`;

function execute(
  root: string,
  file: string,
  readOnlyConnection: boolean,
  statements: Statement[],
  signal: AbortSignal,
) {
  return new Promise<unknown>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--no-warnings", "--input-type=module", "-e", worker],
      { stdio: ["pipe", "pipe", "ignore"] },
    );
    let stopped: LocalError | undefined;
    const stop = (error: LocalError) => {
      stopped ??= error;
      child.kill("SIGKILL");
    };
    const untrack = trackSqliteConnection(root, {
      kill: () =>
        stop(
          new LocalError(
            "conflict",
            "The database connection was closed.",
            409,
          ),
        ),
      closed: new Promise<void>((done) => child.once("close", () => done())),
    });
    const timer = setTimeout(
      () =>
        stop(
          new LocalError(
            "timeout",
            "The database didn't respond within 60 seconds.",
            504,
          ),
        ),
      TIME_LIMIT,
    );
    const abort = () =>
      stop(new LocalError("cancelled", "The request was cancelled.", 409));
    signal.addEventListener("abort", abort, { once: true });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
    });
    child.once("error", reject);
    child.once("close", () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      untrack();
      if (stopped) return reject(stopped);
      try {
        const parsed = JSON.parse(output) as
          | { ok: true; result: unknown }
          | { ok: false; sqlite: boolean; busy: boolean; message: string };
        if (parsed.ok) return resolve(parsed.result);
        if (parsed.busy)
          return reject(
            new LocalError(
              "database_busy",
              "The database file is still being written. Try again.",
              409,
            ),
          );
        if (parsed.sqlite) return reject(invalid(parsed.message));
        reject(new Error(parsed.message));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(
      JSON.stringify({ file, readOnly: readOnlyConnection, statements }),
    );
  });
}

async function isSqliteFile(path: string) {
  const { file } = await openRegular(path);
  try {
    const { bytesRead, buffer } = await file.read(Buffer.alloc(16), 0, 16, 0);
    return bytesRead === 16 && buffer.equals(SQLITE_HEADER);
  } finally {
    await file.close();
  }
}

// A pinned commit is read from a private copy. Its header is switched to the
// rollback journal so a read-only connection never needs a -wal or -shm file.
async function pinnedCopy(scope: PluginFileScope, target: Target) {
  const { bytes } = await readPinned(scope, target);
  if (bytes.length < 16 || !bytes.subarray(0, 16).equals(SQLITE_HEADER))
    throw invalid("This file isn't a SQLite database.");
  if (bytes.length > 19) {
    bytes[18] = 1;
    bytes[19] = 1;
  }
  const dir = await mkdtemp(join(tmpdir(), "work-system-sqlite-"));
  const file = join(dir, "pinned.db");
  await writeFile(file, bytes, { mode: 0o600 });
  return { file, dispose: () => rm(dir, { recursive: true, force: true }) };
}

// 07 CF-23: `local.customFile.sqliteQuery` and `sqliteExec`. The server checks
// that the URI is inside the custom file linked to this view. This device runs
// the SQL, and the server never receives the bytes.
export async function runCustomFileSqlite(
  scope: PluginFileScope,
  name: "local.customFile.sqliteQuery" | "local.customFile.sqliteExec",
  input: unknown,
) {
  const request = localCustomFileSqlite.parse(input);
  const exec = name === "local.customFile.sqliteExec";
  const statements = splitStatements(request.sql, exec);
  if (!exec && statements.length > 1)
    throw invalid("sqlite.query runs one statement.");
  const bound = bind(statements, request.params);
  const view = { viewId: request.viewId, uri: request.uri };
  const read = await scope.verify(view, "read");
  const root = read.grant.writeRoot;
  if (
    root &&
    (root.kind !== "folder" || !request.uri.startsWith(`${root.uri}/`))
  )
    throw forbidden();
  if (exec && (read.grant.ref || !read.grant.writable)) throw readOnly();
  const target = exec ? await scope.verify(view, "write") : read;
  if (target.source !== read.source || target.path !== read.path)
    throw new LocalError("conflict", "The file or its source changed.", 409);
  if (target.grant.ref) {
    const copy = await pinnedCopy(scope, target);
    try {
      return await execute(target.root, copy.file, true, bound, scope.signal);
    } finally {
      await copy.dispose();
    }
  }
  if (!(await isSqliteFile(target.path)))
    throw invalid("This file isn't a SQLite database.");
  scope.check(request.viewId);
  const result = await execute(
    target.root,
    target.path,
    !exec,
    bound,
    scope.signal,
  );
  scope.check(request.viewId);
  return result;
}

// 07 CF-25: the frame learns about a transaction committed outside it from a
// change of this stamp. It covers each SQLite file under the linked folder and
// its -wal file, without reading their contents.
export async function customFileSqliteStamp(
  scope: PluginFileScope,
  input: unknown,
) {
  const request = resourceRequest.parse(input);
  const target = await scope.verify(request, "read");
  if (target.grant.ref) return { stamp: null };
  const folder = await lstat(target.path);
  if (!folder.isDirectory()) return { stamp: null };
  const parts: string[] = [];
  const entries = await readdir(target.path, {
    recursive: true,
    withFileTypes: true,
  });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const name = relative(target.path, path);
    if (name.split("/").includes(".git")) continue;
    if (name.endsWith("-wal") || (await isSqliteFile(path).catch(() => false)))
      parts.push(`${name}\0${fileStamp(await lstat(path, { bigint: true }))}`);
  }
  scope.check(request.viewId);
  if (!parts.length) return { stamp: null };
  return {
    stamp: createHash("sha256").update(parts.sort().join("\n")).digest("hex"),
  };
}
