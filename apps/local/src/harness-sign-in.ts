import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import {
  type HarnessExecutable,
  verifiedExecutable,
} from "./harness-executable.ts";
import { stopProcessGroup } from "./lifetime.ts";

type Harness = "codex" | "claude";

// The harnesses' own sign-in commands (v0.1 04, rule 1-3). Both open the browser themselves.
const signInArgs: Record<Harness, string[]> = {
  codex: ["login"],
  claude: ["auth", "login"],
};

function lastLine(output: string) {
  return stripVTControlCharacters(output)
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);
}

/**
 * Runs one sign-in command per harness for the harness card's Sign in, remembers why the
 * last attempt failed until the next one, and stops the command on Cancel.
 */
export class HarnessSignIn {
  private running = new Map<
    Harness,
    {
      child: ChildProcessWithoutNullStreams;
      cancelled: boolean;
      ended: Promise<{ cancelled: boolean }>;
    }
  >();
  private failures = new Map<Harness, string>();

  signingIn(harness: Harness) {
    return this.running.has(harness);
  }
  failure(harness: Harness) {
    return this.failures.get(harness);
  }
  fail(harness: Harness, reason: string) {
    this.failures.set(harness, reason);
  }
  forget(harness: Harness) {
    this.failures.delete(harness);
  }
  /** Starts the command, or joins the one already running, and resolves when it ends. */
  run(harness: Harness, binary: HarnessExecutable, cwd: string) {
    const current = this.running.get(harness);
    if (current) return current.ended;
    this.failures.delete(harness);
    // stdin stays open so a harness that also offers pasting a code keeps waiting for the browser.
    const child = spawn(
      verifiedExecutable(binary, harness).target,
      signInArgs[harness],
      {
        shell: false,
        cwd,
        stdio: "pipe",
        detached: true,
      },
    );
    let output = "";
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-4000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.stdin.on("error", () => {});
    const entry = {
      child,
      cancelled: false,
      ended: new Promise<{ cancelled: boolean }>((resolve) => {
        const end = (failure?: string) => {
          if (this.running.get(harness) !== entry) return;
          this.running.delete(harness);
          if (!entry.cancelled && failure) this.failures.set(harness, failure);
          resolve({ cancelled: entry.cancelled });
        };
        child.once("error", (error) => end(error.message));
        child.once("exit", (code) =>
          end(
            code === 0
              ? undefined
              : (lastLine(output) ?? `The sign-in exited with code ${code}.`),
          ),
        );
      }),
    };
    this.running.set(harness, entry);
    return entry.ended;
  }
  /** Ends the running command. The connection goes back to signed out without a failure. */
  async cancel(harness: Harness) {
    const current = this.running.get(harness);
    if (!current) return;
    current.cancelled = true;
    stopProcessGroup(current.child);
    await current.ended;
  }
  close() {
    for (const harness of this.running.keys()) void this.cancel(harness);
  }
}
