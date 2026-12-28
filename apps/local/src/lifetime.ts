import { AsyncLocalStorage } from "node:async_hooks";
import { type ChildProcess, spawn } from "node:child_process";
import { LocalError } from "./http.ts";

export const reflogAction = new AsyncLocalStorage<string>();
export const gitInput = new AsyncLocalStorage<string>();
export const cloneProgress = new AsyncLocalStorage<(percent: number) => void>();
export const lifetime = new AsyncLocalStorage<AbortSignal>();
export type GitCredential = {
  token: string;
  author?: { name: string; email: string };
};
// 03 GH-10: the Git commands that a project command runs authenticate with the
// member's connected GitHub account. The token stays in this process and in the
// environment of the one Git child that needs it.
export const gitAccount = new AsyncLocalStorage<{
  credential: (author: boolean) => Promise<GitCredential>;
}>();
const remoteCommands = new Set(["clone", "fetch", "push", "ls-remote"]);
// The repository address a remote command reaches, after this Mac's
// url.*.insteadOf rewrites. Only GitHub HTTPS addresses use the member's token.
async function reachesGitHub(cwd: string, args: string[], subcommand: string) {
  const target =
    args
      .slice(args.indexOf(subcommand) + 1)
      .find((arg) => !arg.startsWith("-")) ?? "origin";
  const url = await run(cwd, ["ls-remote", "--get-url", target], {}).catch(
    () => "",
  );
  return url.trim().toLowerCase().startsWith("https://github.com/");
}
// The Git commands that write a commit and so need an author and committer.
function createsCommit(args: string[], subcommand: string) {
  const rest = args.slice(args.indexOf(subcommand) + 1);
  if (subcommand === "stash") return ["push", "save"].includes(rest[0] ?? "");
  if (subcommand === "merge") return !rest.includes("--ff-only");
  if (subcommand === "rebase")
    return !rest.some((arg) => ["--abort", "--quit"].includes(arg));
  return ["commit", "cherry-pick", "revert"].includes(subcommand);
}
const credentialHelper =
  '!f() { test "$1" = get && printf \'username=x-access-token\\npassword=%s\\n\' "$WORK_SYSTEM_GIT_TOKEN"; }; f';
const authenticationFailure =
  /Authentication failed|could not read Username|Invalid username or password|Permission to \S+ denied|Repository not found|requested URL returned error: 40[13]/i;
// Stops a harness spawned with `detached: true` together with the tool commands
// it started in the same process group: SIGTERM first, SIGKILL after the grace.
export function stopProcessGroup(child: ChildProcess, graceMs = 2000) {
  const signal = (name: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, name);
    } catch {
      child.kill(name);
    }
  };
  signal("SIGTERM");
  setTimeout(() => signal("SIGKILL"), graceMs).unref();
}
export function checkSession() {
  lifetime.getStore()?.throwIfAborted();
}

async function hasIdentity(cwd: string) {
  const values = await Promise.all(
    ["user.name", "user.email"].map((key) =>
      run(cwd, ["config", "--get", key], {}).then(
        (value) => value.trim() !== "",
        () => false,
      ),
    ),
  );
  return values.every(Boolean);
}
// The Git configuration and environment of one app-run Git command.
async function accountOptions(
  cwd: string,
  args: string[],
  subcommand: string | undefined,
): Promise<{ config: string[]; env: Record<string, string>; remote: boolean }> {
  const account = gitAccount.getStore();
  if (!account || !subcommand) return { config: [], env: {}, remote: false };
  const remote =
    remoteCommands.has(subcommand) &&
    (await reachesGitHub(cwd, args, subcommand));
  const author = createsCommit(args, subcommand) && !(await hasIdentity(cwd));
  if (!remote && !author) return { config: [], env: {}, remote: false };
  // Without a credential a commit keeps Git's own missing-identity error.
  const credential = remote
    ? await account.credential(author)
    : await account.credential(author).catch(() => undefined);
  if (!credential) return { config: [], env: {}, remote: false };
  const config = remote
    ? [
        // An empty helper drops every helper this Mac configured (keychain,
        // gh, stored files), so Git can't use or store another account.
        "-c",
        "credential.helper=",
        "-c",
        `credential.https://github.com.helper=${credentialHelper}`,
      ]
    : [];
  if (author && credential.author)
    config.push(
      "-c",
      `user.name=${credential.author.name}`,
      "-c",
      `user.email=${credential.author.email}`,
    );
  return {
    config,
    env: remote ? { WORK_SYSTEM_GIT_TOKEN: credential.token } : {},
    remote,
  };
}
export async function git(cwd: string, ...args: string[]) {
  checkSession();
  const subcommand = args.find((arg) => !arg.startsWith("-"));
  const account = await accountOptions(cwd, args, subcommand);
  return run(cwd, [...account.config, ...args], account.env).catch(
    (error: unknown) => {
      if (
        account.remote &&
        error instanceof LocalError &&
        authenticationFailure.test(error.message)
      )
        throw new LocalError(
          "github_authorization_failed",
          "Reconnect your GitHub account and try again.",
          403,
        );
      throw error;
    },
  );
}
// Only check-ignore uses exit 1 to mean that no input path matched.
// Keep the actual child status until this decision, before errors are redacted.
export async function ignoredProjectPaths(root: string, paths: string[]) {
  if (!paths.length) return new Set<string>();
  const result = await gitInput.run(`${paths.join("\0")}\0`, () =>
    run(root, ["check-ignore", "--no-index", "-z", "--stdin"], {}, "ignore"),
  );
  return new Set(result.split("\0").filter(Boolean));
}

function run(
  cwd: string,
  args: string[],
  extraEnv: Record<string, string>,
  mode?: "ignore",
) {
  checkSession();
  const scope = lifetime.getStore();
  return new Promise<string>((resolve, reject) => {
    const child = spawn(
      "git",
      [
        // git check-ignore rejects --literal-pathspecs (exit 128) and already takes literal paths.
        ...(args[0] === "check-ignore" ? [] : ["--literal-pathspecs"]),
        ...(reflogAction.getStore()
          ? ["-c", "core.logAllRefUpdates=true"]
          : []),
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "protocol.ext.allow=never",
        ...args,
      ],
      {
        cwd,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          ...process.env,
          ...(reflogAction.getStore()
            ? { GIT_REFLOG_ACTION: reflogAction.getStore() }
            : {}),
          ...extraEnv,
          GIT_PAGER: "cat",
          GIT_TERMINAL_PROMPT: "0",
          LC_ALL: "C",
        },
      },
    );
    child.stdin.on("error", (error) => {
      if (mode === "ignore") reject(error);
    });
    child.stdin.end(gitInput.getStore());
    const output: Buffer[] = [],
      errors: Buffer[] = [];
    let size = 0,
      stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
    };
    const timer = setTimeout(stop, 90000);
    scope?.addEventListener("abort", stop, { once: true });
    const append = (chunks: Buffer[], data: Buffer) => {
      size += data.length;
      if (size > 8 * 1024 * 1024) stop();
      else chunks.push(data);
    };
    child.stdout.on("data", (data) => append(output, data));
    const progress = cloneProgress.getStore();
    let carry = "";
    child.stderr.on("data", (data: Buffer) => {
      if (progress) {
        const value = carry + data.toString();
        for (const match of value.matchAll(/Receiving objects:\s*(\d+)%/g))
          progress(Number(match[1]));
        carry = value.slice(-32);
      }
      append(errors, data);
    });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      scope?.removeEventListener("abort", stop);
      if (scope?.aborted) {
        reject(scope.reason);
        return;
      }
      const clean = !stopped && !signal;
      if (mode === "ignore" && clean && code === 1 && size === 0) {
        resolve("");
        return;
      }
      if (
        code === 0 &&
        clean &&
        (mode !== "ignore" || (output.length && !errors.length))
      ) {
        resolve(Buffer.concat(output).toString());
        return;
      }
      const message = Buffer.concat(errors)
        .toString()
        .trim()
        .replace(/(https?:\/\/)[^/@\s]+@/gi, "$1")
        .slice(0, 1200);
      reject(
        new LocalError(
          "git_failed",
          message || "Git could not complete the operation.",
          409,
        ),
      );
    });
  });
}
