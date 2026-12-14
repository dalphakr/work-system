import { accessSync, constants, lstatSync, realpathSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { LocalError } from "./http.ts";
import { checkSession } from "./lifetime.ts";

type Harness = "codex" | "claude";
type FileIdentity = { target: string; stamp: string };

// A path may be displayed in the connection card, but neither a path nor a
// serialized copy of the card grants permission to start a process.
export type HarnessExecutable = Readonly<{ path: string }>;
const grants = new WeakMap<
  HarnessExecutable,
  { harness: Harness; file: FileIdentity; current: () => boolean }
>();

function invalidExecutable() {
  return new LocalError(
    "invalid_executable",
    "Choose an executable file.",
    400,
  );
}

function chooseAgain() {
  return new LocalError(
    "not_found",
    "Choose the harness executable again.",
    404,
  );
}

function installedHarness(name: Harness): Harness {
  if (name === "codex") return "codex";
  if (name === "claude") return "claude";
  throw invalidExecutable();
}

function identify(path: string): FileIdentity | undefined {
  if (typeof path !== "string" || !isAbsolute(path) || /[\0\r\n]/u.test(path))
    return;
  try {
    // npm and Homebrew commonly install symlinks. Pin the actual file, not
    // the link or just the selected basename.
    const target = realpathSync.native(path);
    accessSync(target, constants.X_OK);
    const file = lstatSync(target, { bigint: true });
    if (
      !file.isFile() ||
      (file.uid !== 0n && Number(file.uid) !== process.getuid?.()) ||
      (file.mode & 0o6022n) !== 0n
    )
      return;
    const stamp = [
      file.dev,
      file.ino,
      file.size,
      file.ctimeNs,
      file.mtimeNs,
    ].join(":");
    return { target, stamp };
  } catch {
    return;
  }
}

// Called synchronously, immediately before spawn/execFile, including probes
// and retries which may run long after the executable was first resolved.
export function verifiedExecutable(
  handle: HarnessExecutable,
  expected?: Harness,
) {
  checkSession();
  const grant = grants.get(handle);
  if (
    !grant ||
    (expected !== undefined && grant.harness !== expected) ||
    !grant.current()
  )
    throw invalidExecutable();
  const current = identify(handle.path);
  if (
    current?.target !== grant.file.target ||
    current.stamp !== grant.file.stamp
  )
    throw invalidExecutable();
  return grant.file;
}

// Only the native parent's file picker writes this registration's private DB.
// Old path-only JSON preferences cannot attest which file the user picked.
export class HarnessExecutables {
  readonly #dir: string;
  readonly #db?: DatabaseSync;

  constructor(dir: string, db?: DatabaseSync) {
    this.#dir = dir;
    this.#db = db;
    db?.exec(`CREATE TABLE IF NOT EXISTS harness_executables(
      harness TEXT PRIMARY KEY CHECK(harness IN ('codex','claude')),
      path TEXT NOT NULL, target TEXT NOT NULL, stamp TEXT NOT NULL)`);
  }

  choose(name: Harness, path: string) {
    const harness = installedHarness(name);
    const file = identify(path);
    if (!this.#db || !file) throw invalidExecutable();
    checkSession();
    this.#db
      .prepare(`INSERT INTO harness_executables(harness,path,target,stamp) VALUES(?,?,?,?)
      ON CONFLICT(harness) DO UPDATE SET path=excluded.path,target=excluded.target,stamp=excluded.stamp`)
      .run(harness, path, file.target, file.stamp);
    return { ok: true };
  }

  #selection(harness: Harness) {
    const selected = this.#db
      ?.prepare(
        "SELECT path,target,stamp FROM harness_executables WHERE harness=?",
      )
      .get(harness);
    if (selected) return selected;
    // Never reinterpret a legacy picker choice as permission to run a
    // different CLI from PATH. Only a new native choice supersedes it.
    const legacy = join(
      this.#dir,
      "harness-executables",
      harness === "codex" ? "codex.json" : "claude.json",
    );
    try {
      if (!lstatSync(legacy, { throwIfNoEntry: false })) return;
    } catch {
      // An unreadable preference is not an empty preference.
    }
    throw chooseAgain();
  }

  async resolve(name: Harness): Promise<HarnessExecutable> {
    const harness = installedHarness(name);
    const selected = this.#selection(harness);
    const issue = (path: string, file: FileIdentity) => {
      const handle = Object.freeze({ path });
      grants.set(handle, {
        harness,
        file: Object.freeze(file),
        current: () => {
          if (this.#db && !this.#db.isOpen) return false;
          const now = this.#selection(harness);
          return (
            now?.path === selected?.path &&
            now?.target === selected?.target &&
            now?.stamp === selected?.stamp
          );
        },
      });
      return handle;
    };
    if (selected) {
      const { path, target, stamp } = selected;
      if (typeof path === "string") {
        const file = identify(path);
        if (file && file.target === target && file.stamp === stamp)
          return issue(path, file);
      }
      // Do not silently switch accounts or run a replacement at the same path.
      throw chooseAgain();
    }
    for (const path of await installedCandidates(harness)) {
      if (!path) continue;
      const file = identify(path);
      if (file) return issue(path, file);
    }
    throw new LocalError(
      "not_found",
      `${harness === "codex" ? "Codex" : "Claude Code"} not found.`,
      404,
    );
  }
}

async function installedCandidates(harness: Harness) {
  const override =
    harness === "codex"
      ? process.env.WORK_SYSTEM_CODEX_PATH
      : process.env.WORK_SYSTEM_CLAUDE_PATH;
  const candidates = [
    override,
    ...(process.env.PATH ?? "")
      .split(":")
      .filter(isAbsolute)
      .map((p) => join(p, harness === "codex" ? "codex" : "claude")),
  ];
  if (harness === "codex")
    candidates.push(
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
    );
  if (harness === "claude") {
    const releases = join(
      homedir(),
      "Library",
      "Application Support",
      "Claude",
      "claude-code",
    );
    for (const version of (await readdir(releases).catch(() => []))
      .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) {
      for (const build of (
        await readdir(join(releases, version)).catch(() => [])
      ).filter((v) => /^[a-f0-9]+$/.test(v))) {
        candidates.push(
          join(
            releases,
            version,
            build,
            "claude.app",
            "Contents",
            "MacOS",
            "claude",
          ),
        );
      }
    }
  }
  return candidates;
}
