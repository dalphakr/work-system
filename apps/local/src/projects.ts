import { isUtf8 } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  chmod,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { devNull } from "node:os";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  sep,
} from "node:path";
import {
  type AttachmentReader,
  copyProjectAttachment,
} from "./attachment-project-copy.ts";
import { baseMergeCommand } from "./base-merge.ts";
import { saveDocumentImage } from "./document-image.ts";
import { fileAccessMode, fileExportCommand, fileStamp } from "./file-access.ts";
import { readFileBundle } from "./file-bundle.ts";
import {
  assertPathNamesWithinLimit,
  changes,
  fileOperation,
  fileSystemFailure,
  hasUnmergedConflicts,
  releaseWorkingCopySqlite,
  revealProjectFolder,
  verifyWritableFile,
  withFileParents,
} from "./file-operations.ts";
import { inspectCommentPath } from "./file-path-info.ts";
import { previewCommand } from "./file-preview.ts";
import { workingTree } from "./file-tree.ts";
import {
  checkSession,
  type GitCredential,
  git,
  gitAccount,
} from "./lifetime.ts";
import {
  commitRef,
  pinnedCommands,
  pinnedFileCommand,
  pullFileDiff,
} from "./pinned-files.ts";
import {
  commitSelection,
  type PrivatePublicationGate,
  privatePull,
  pushCommit,
} from "./private-pull.ts";

export { git } from "./lifetime.ts";

import { z } from "zod";
import { LocalError } from "./http.ts";
import type { PluginFileScope } from "./plugins/file-scope.ts";

export const id = z.string().min(1).max(250);
export const assignedBranch = z
  .string()
  .regex(
    /^(?:issue\/[a-z][a-z0-9]*-\d+|[a-z][a-z0-9]*-\d+(?:-[a-z0-9][a-z0-9-]{0,39})?)$/,
  )
  .refine((name) => !name.includes("--"), "Invalid assigned Issue branch.");
const project = z.object({ projectId: id });
const cleanupInput = z.object({
  branch: assignedBranch,
  headSha: commitRef,
  issueKey: z.string().regex(/^[a-z][a-z0-9]*-\d+$/i),
});
// Issues the member's GitHub credential for the project's repository (03 GH-10).
export type GitCredentialSource = (
  projectId: string,
  author: boolean,
) => Promise<{
  repository: string;
  password: string;
  author?: { name: string; email: string };
}>;
const repoName = z
  .string()
  .regex(/^[a-z\d][a-z\d-]*\/[a-z\d._-]+$/i)
  .refine((s) => ![".", ".."].includes(s.split("/")[1] ?? ""));
const connectInput = project.extend({
  name: z.string().min(1).max(200).optional(),
  grantId: z.string().uuid(),
  method: z.enum(["existing", "clone"]),
  repository: repoName,
  projectPath: z.string().default(""),
  defaultBranch: z.string().min(1),
});
const folderGrantRequired = () =>
  new LocalError(
    "folder_grant_required",
    "Choose a folder in the desktop app.",
    403,
  );
const mapping = z.object({
  name: z.string().max(200).optional(),
  projectId: id,
  root: z.string(),
  repository: repoName,
  projectPath: z.string(),
  defaultBranch: z.string(),
});
export type Mapping = z.infer<typeof mapping>;
export const hash = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");

export async function store(file: string, data: unknown) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(data), { flag: "wx", mode: 0o600 });
    checkSession();
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
export const relativePath = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (s) =>
      !isAbsolute(s) &&
      !s.includes("\\") &&
      !s.includes("\0") &&
      s
        .split("/")
        .every(
          (p) => p && p !== "." && p !== ".." && p.toLowerCase() !== ".git",
        ),
  );
const pullSelection = z.object({
  paths: z.array(relativePath).max(5000),
  message: z.string().trim().min(1).max(500),
  branch: assignedBranch,
});

export function safePath(root: string, path: string) {
  return join(root, relativePath.parse(path));
}
export async function verifyParent(root: string, file: string) {
  if (
    (await realpath(dirname(file))) !== dirname(file) ||
    relative(root, file).split(sep).includes("..")
  )
    throw new LocalError("invalid_path", "Path crosses a symbolic link.");
}
export async function fileData(root: string, path: string) {
  const file = safePath(root, path);
  await verifyParent(root, file);
  const handle = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || info.size > 4 * 1024 * 1024)
      throw new LocalError("unsupported_file", "Cannot preview this file.");
    return {
      bytes: await handle.readFile(),
      mode: Number(info.mode),
      stamp: fileStamp(info),
    };
  } finally {
    await handle.close();
  }
}
export function projectFileSource(
  dir: string,
  mapping: Mapping,
  root: string,
  path: string,
  checkout: string,
) {
  return hash(
    JSON.stringify([
      dir,
      mapping.projectId,
      mapping.repository,
      root,
      path,
      checkout,
    ]),
  );
}
function fileContent(path: string, source: string, bytes: Buffer) {
  const binary =
    !isUtf8(bytes) ||
    bytes.subarray(0, 8192).includes(0) ||
    /\.(pdf|png|jpe?g|gif|webp)$/i.test(path);
  return {
    path,
    source,
    content: bytes.toString(binary ? "base64" : "utf8"),
    encoding: binary ? "base64" : "utf8",
    revision: hash(bytes),
  };
}
function githubSlug(url: string) {
  return /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^\s]+)$/i
    .exec(url.trim())?.[1]
    ?.replace(/\.git$/i, "")
    .toLowerCase();
}
export async function verifyRemote(m: Mapping, pushing = false) {
  const expected = m.repository.toLowerCase();
  const matchesRemote = async (remote: string) => {
    const urls = (
      await git(
        m.root,
        "remote",
        "get-url",
        ...(pushing ? ["--push"] : []),
        "--all",
        remote,
      ).catch(() => "")
    )
      .trim()
      .split("\n")
      .filter(Boolean);
    return urls.length > 0 && urls.every((s) => githubSlug(s) === expected);
  };
  // Prefer origin. Only enumerate fallback remotes if its URLs don't match.
  if (await matchesRemote("origin")) return "origin";
  if (!pushing) {
    const remotes = (await git(m.root, "remote").catch(() => ""))
      .trim()
      .split("\n")
      .filter((name) => name && name !== "origin");
    for (const remote of remotes) {
      if (!remote.startsWith("-") && (await matchesRemote(remote)))
        return remote;
    }
  }
  throw new LocalError(
    "repository_mismatch",
    `This folder isn't a clone of ${m.repository}.`,
  );
}
export async function folderIdentity(root: string) {
  const info = await stat(root, { bigint: true });
  return hash([info.dev, info.ino, info.birthtimeNs].join("/"));
}
export async function branch(root: string) {
  return (await git(root, "branch", "--show-current")).trimEnd();
}
async function branchName(root: string, value: string) {
  if (
    value.startsWith("-") ||
    (await git(root, "check-ref-format", "--branch", value).then(
      (s) => s.trimEnd() !== value,
      () => true,
    ))
  )
    throw new LocalError("invalid_branch", "Invalid branch name.");
  return value;
}
function requireIssueBranch(
  target: string,
  issueKey: string,
  defaultBranch: string,
) {
  const key = issueKey.toLowerCase();
  if (
    target === defaultBranch ||
    (target !== key &&
      target !== `issue/${key}` &&
      !target.startsWith(`${key}-`))
  )
    throw new LocalError(
      "wrong_branch",
      "The assigned branch belongs to a different Issue.",
      409,
    );
}
async function isAncestor(root: string, ancestor: string, head: string) {
  return git(root, "merge-base", "--is-ancestor", ancestor, head).then(
    () => true,
    () => false,
  );
}
async function tracked(root: string, path: string) {
  return (await git(root, "ls-files", "-z", "--", path))
    .split("\0")
    .includes(path);
}
async function readDiff(
  root: string,
  path: string,
  revision: string,
  scoped: boolean,
  files?: ReadonlyMap<string, Awaited<ReturnType<typeof changes>>[number]>,
) {
  const status = files
    ? files.get(path)
    : (await changes(root)).find((change) => change.path === path);
  if (scoped && !status)
    throw new LocalError(
      "changes_changed",
      "Refresh your file selection.",
      409,
    );
  if (!scoped || status?.status !== "deleted")
    await verifyParent(root, safePath(root, path));
  if (
    scoped &&
    status?.status === "renamed" &&
    status.originalPath &&
    !(await tracked(root, path))
  ) {
    // changes() matches an unstaged move by comparing the two blob hashes.
    return `rename from ${status.originalPath}\nrename to ${path}\n`;
  }
  if (status?.status === "added" && !(await tracked(root, path))) {
    const { bytes } = await fileData(root, path);
    return bytes.includes(0)
      ? "Binary file added"
      : bytes
          .toString()
          .split("\n")
          .map((s) => `+${s}`)
          .join("\n");
  }
  return git(
    root,
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    ...(scoped ? ["--relative"] : []),
    revision,
    "--",
    ...(scoped && status?.originalPath ? [status.originalPath] : []),
    path,
  );
}

async function fetchDefaultBranch(root: string, m: Mapping, remote: string) {
  const ref = `refs/remotes/${remote}/${m.defaultBranch}`;
  const branch = await branchName(root, m.defaultBranch);
  await git(
    root,
    "fetch",
    "--no-tags",
    "--no-prune",
    "--no-recurse-submodules",
    "--no-write-fetch-head",
    "--refmap=",
    remote,
    `refs/heads/${branch}:${ref}`,
  );
  return ref;
}

async function defaultBranchTip(
  root: string,
  m: Mapping,
  fetchMissing: boolean,
) {
  const ref = `refs/remotes/origin/${m.defaultBranch}`;
  const tip = async () =>
    (
      await git(root, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`)
    ).trimEnd();
  const existing = await tip().catch(() => null);
  if (existing || !fetchMissing) return existing;
  // The caller verified origin and the Issue checkout. An explicit refspec
  // fills only this tracking ref, even when remote.origin.fetch excludes it.
  await fetchDefaultBranch(root, m, "origin").catch(() => {
    checkSession();
  });
  // A concurrent reader may already have fetched the same branch.
  return tip().catch(() => null);
}

async function incompleteShallowRange(
  root: string,
  base: string,
  revision: string,
) {
  if (
    (await git(root, "rev-parse", "--is-shallow-repository")).trim() !== "true"
  )
    return false;
  const file = (
    await git(
      root,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "shallow",
    )
  ).trimEnd();
  const shallow = new Set((await readFile(file, "utf8")).trim().split("\n"));
  const roots = await git(
    root,
    "rev-list",
    "--max-parents=0",
    `${base}...${revision}`,
    "--",
  );
  return roots
    .trim()
    .split("\n")
    .some((sha) => shallow.has(sha));
}

async function readStatus(
  root: string,
  m: Mapping,
  current: string,
  revision: string,
  includeMessages: boolean,
) {
  const base = await defaultBranchTip(root, m, includeMessages);
  const count = async (ref: string) =>
    git(root, "rev-list", "--count", `${ref}..${revision}`, "--").then(
      (n) => Number(n.trim()),
      () => null,
    );
  const incomplete =
    base && (await incompleteShallowRange(root, base, revision));
  const comparisonError = !base
    ? `Cannot compare commits with origin/${m.defaultBranch}. Check remote access and retry.`
    : incomplete
      ? "The clone is missing commit history. Fetch the missing history and retry."
      : undefined;
  let messages: string[] | null = null;
  let aheadOfBase: number | null = null;
  if (base && !incomplete) {
    if (includeMessages) {
      messages = (
        await git(
          root,
          "log",
          "--reverse",
          "--no-patch",
          "--no-notes",
          "--no-show-signature",
          "-z",
          "--format=%B",
          `${base}..${revision}`,
          "--",
          ...(m.projectPath ? ["."] : []),
        )
      )
        .split("\0")
        .slice(0, -1)
        .map((message) => message.replace(/\n$/, ""));
      aheadOfBase = messages.length;
    } else aheadOfBase = await count(base);
  }
  return {
    connected: true,
    folderPath: root,
    branch: current,
    changes: await changes(root),
    conflicted: await hasUnmergedConflicts(root),
    unpushed: current ? await count(`refs/remotes/origin/${current}`) : null,
    aheadOfBase,
    ...(includeMessages
      ? { aheadCommitMessages: messages, comparisonError }
      : {}),
  };
}

async function readProjectGit(
  m: Mapping,
  root: string,
  name: string,
  input: unknown,
) {
  const { branch: requested, checkoutOnly } = z
    .object({
      branch: assignedBranch.optional(),
      checkoutOnly: z.boolean().optional(),
    })
    .parse(input);
  const current = await branch(root);
  // File views need the checkout, not changes, commit ranges or unpushed counts.
  if (name === "local.getStatus" && !requested && checkoutOnly)
    return { connected: true, folderPath: root, branch: current };
  const wrongBranch = () =>
    new LocalError("wrong_branch", "Switch to this issue branch first.", 409);
  let revision = "HEAD";
  if (requested) {
    z.object({ expectedMemberId: id }).parse(input);
    if (current !== requested) throw wrongBranch();
    await verifyRemote(m);
    revision = (
      await git(
        root,
        "rev-parse",
        "--verify",
        `refs/heads/${requested}^{commit}`,
      )
    ).trimEnd();
  }
  let result: unknown;
  if (name === "local.getDiff") {
    await verifyRemote(m);
    const head = () =>
      git(root, "rev-parse", "--verify", "--quiet", "HEAD").then(
        (value) => value.trimEnd(),
        () => null,
      );
    const before = await head();
    // Before the repository's first commit, staged changes are relative to the empty tree.
    revision =
      before ??
      (await git(root, "hash-object", "-t", "tree", devNull)).trimEnd();
    const { paths } = z
      .object({ paths: z.array(relativePath).max(5000) })
      .parse(input);
    const status = before
      ? await readStatus(root, m, current, revision, true)
      : {
          changes: await changes(root),
          aheadCommitMessages: [],
          comparisonError: undefined,
        };
    const changed = new Map(status.changes.map((file) => [file.path, file]));
    const files = [];
    for (const path of new Set(paths)) {
      files.push({
        path,
        diff: await readDiff(root, path, revision, true, changed),
      });
    }
    if ((await branch(root)) !== current || (await head()) !== before)
      throw new LocalError(
        "changes_changed",
        "The current branch changed. Refresh and try again.",
        409,
      );
    return {
      files,
      aheadCommitMessages: status.aheadCommitMessages,
      comparisonError: status.comparisonError,
    };
  }
  if (name === "local.getFileDiff") {
    const filePath = z.object({ path: relativePath }).parse(input).path;
    const diff = await readDiff(root, filePath, revision, !!requested);
    const isBinary =
      diff === "Binary file added" ||
      /^Binary files .* differ$/m.test(diff) ||
      /^GIT binary patch$/m.test(diff);
    if (isBinary) {
      const before = await git(
        root,
        "cat-file",
        "-s",
        `${revision}:${filePath}`,
      )
        .then((s) => {
          const n = Number(s.trim());
          return Number.isFinite(n) ? n : undefined;
        })
        .catch(() => undefined);
      const after = await stat(safePath(root, filePath))
        .then((info) => info.size)
        .catch(() => undefined);
      result = {
        diff,
        isBinary: true,
        byteSize: {
          ...(before !== undefined ? { before } : {}),
          ...(after !== undefined ? { after } : {}),
        },
      };
    } else {
      result = { diff };
    }
  } else {
    result = await readStatus(root, m, current, revision, !!requested);
  }
  if (requested) {
    if ((await branch(root)) !== current) throw wrongBranch();
    if ((await git(root, "rev-parse", "HEAD")).trimEnd() !== revision)
      throw new LocalError(
        "changes_changed",
        "The issue branch changed. Refresh and try again.",
        409,
      );
  }
  return result;
}

// A single read owns this binding, including any final disk validation.
type FileOpen = { m: Mapping; root: string; confirm?: () => Promise<void> };

export class Projects {
  dir: string;
  grants = new Map<string, string>();
  private readonly fileAccess?: (
    mapping: Mapping,
    write: boolean,
  ) => Promise<void>;
  private readonly activeAgentRuns?: (
    projectId: string,
    excludeRunId?: string,
  ) => number;
  private readonly attachmentReader?: AttachmentReader;
  private readonly gitCredential?: GitCredentialSource;
  private readonly reservePrivatePublication?: (
    projectId: string,
    threadId: string,
    branch: string,
    selection: { paths?: string[]; dataTargets: string[]; draft?: boolean },
  ) => ReturnType<PrivatePublicationGate>;
  constructor(
    dir: string,
    fileAccess?: (mapping: Mapping, write: boolean) => Promise<void>,
    activeAgentRuns?: (projectId: string, excludeRunId?: string) => number,
    attachmentReader?: AttachmentReader,
    gitCredential?: GitCredentialSource,
    reservePrivatePublication?: Projects["reservePrivatePublication"],
  ) {
    this.attachmentReader = attachmentReader;
    this.dir = dir;
    this.fileAccess = fileAccess;
    this.activeAgentRuns = activeAgentRuns;
    this.gitCredential = gitCredential;
    this.reservePrivatePublication = reservePrivatePublication;
  }
  // 03 GH-10: Git commands run for this project use the member's connected
  // GitHub account, issued for the project's repository. One credential
  // serves every Git command of the same project command.
  withGitAccount<T>(
    projectId: string,
    repository: () => Promise<string>,
    run: () => Promise<T>,
  ) {
    const source = this.gitCredential;
    if (!source) return run();
    let issued: Promise<GitCredential> | undefined;
    let withAuthor = false;
    const request = async (author: boolean): Promise<GitCredential> => {
      const credential = await source(projectId, author);
      if (
        credential.repository.toLowerCase() !==
        (await repository()).toLowerCase()
      )
        throw new LocalError(
          "repository_mismatch",
          "The connected project folder changed.",
          403,
        );
      return { token: credential.password, author: credential.author };
    };
    return gitAccount.run(
      {
        credential: (author) => {
          if (!issued || (author && !withAuthor)) {
            issued = request(author);
            withAuthor = author;
          }
          return issued;
        },
      },
      run,
    );
  }
  async grant(folder: string) {
    if (!isAbsolute(folder) || !(await stat(folder)).isDirectory())
      throw new LocalError("invalid_folder", "Choose a directory.");
    const grantId = randomUUID();
    this.grants.set(grantId, await realpath(folder));
    return { grantId };
  }
  mappingFile(projectId: string) {
    return join(this.dir, "projects", `${hash(projectId)}.json`);
  }
  private deferredCleanupFile(projectId: string) {
    return join(this.dir, "deferred-cleanups", `${hash(projectId)}.json`);
  }
  private async deferredCleanups(projectId: string) {
    const raw = await readFile(this.deferredCleanupFile(projectId), "utf8")
      .then((text): unknown => JSON.parse(text))
      .catch(() => []);
    return z.array(cleanupInput).catch([]).parse(raw);
  }
  /**
   * Runs the merge cleanups that waited for the project's Agent runs once
   * none is left (03 MG-08.5, 04 7-9).
   */
  async runDeferredCleanups(projectId: string) {
    if ((this.activeAgentRuns?.(projectId) ?? 0) > 0) return;
    const pending = await this.deferredCleanups(projectId);
    if (!pending.length) return;
    await rm(this.deferredCleanupFile(projectId), { force: true });
    // Like the cleanup right after a merge, one that fails (an unlinked or
    // missing folder) leaves the folder as it is.
    for (const cleanup of pending)
      await this.command("local.cleanupMerged", {
        projectId,
        ...cleanup,
      }).catch(() => {});
  }
  async listMappings() {
    const dir = join(this.dir, "projects");
    const entries = await readdir(dir).catch(() => []);
    return Promise.all(
      entries
        .filter((n) => n.endsWith(".json"))
        .map(async (n) =>
          mapping.parse(JSON.parse(await readFile(join(dir, n), "utf8"))),
        ),
    );
  }
  private async readMapping(projectId: string) {
    const raw = await readFile(this.mappingFile(projectId), "utf8").catch(
      () => {
        throw new LocalError("not_connected", "Connect a local folder.", 404);
      },
    );
    const m = mapping.parse(JSON.parse(raw));
    if (m.projectId !== projectId)
      throw new LocalError(
        "repository_mismatch",
        "The connected project changed.",
        403,
      );
    const root = m.projectPath ? safePath(m.root, m.projectPath) : m.root;
    return { m, root };
  }
  async resolve(projectId: string) {
    const { m, root } = await this.readMapping(projectId);
    if (
      (await realpath(m.root).catch(() => null)) !== m.root ||
      (await git(m.root, "rev-parse", "--show-toplevel")).trimEnd() !== m.root
    )
      throw new LocalError(
        "folder_missing",
        "Folder not found.",
        404,
        undefined,
        undefined,
        { folderPath: m.root },
      );
    if ((await realpath(root).catch(() => null)) !== root)
      throw new LocalError(
        "folder_missing",
        "Folder not found.",
        404,
        undefined,
        undefined,
        { folderPath: root },
      );
    return { m, root };
  }
  async runChanges(
    projectId: string,
    cwd: string,
    identity: string | undefined,
    path?: string,
  ) {
    const original = async () => {
      const { m, root } = await this.resolve(projectId);
      if (
        root !== cwd ||
        (identity && (await folderIdentity(root)) !== identity)
      )
        throw new LocalError(
          "folder_changed",
          "Reconnect the original project folder.",
          409,
        );
      await verifyRemote(m);
      return m;
    };
    const m = await original();
    const current = await branch(cwd);
    const files = await changes(cwd);
    const selected = files.find((f) => f.path === path) ?? files[0];
    const diff = selected
      ? await readDiff(cwd, relativePath.parse(selected.path), "HEAD", true)
      : null;
    await original();
    if (current !== (await branch(cwd)))
      throw new LocalError(
        "changes_changed",
        "The current branch changed. Refresh and try again.",
        409,
      );
    return {
      projectId,
      name: m.name ?? m.repository,
      branch: current,
      changes: files,
      selected: selected?.path ?? null,
      diff,
    };
  }
  // The network clone of local.connectFolder. The runtime runs it outside the
  // shared command queue, then registers the folder there as an existing one.
  async cloneFolder(input: unknown) {
    const config = connectInput.parse(input);
    const parent = this.grants.get(config.grantId);
    if (!parent) throw folderGrantRequired();
    this.grants.delete(config.grantId);
    const root = join(parent, basename(config.repository));
    if (await exists(root))
      throw new LocalError("folder_exists", "The destination already exists.");
    const temp = join(parent, `.work-system-clone-${randomUUID()}`);
    try {
      await this.withGitAccount(
        config.projectId,
        async () => config.repository,
        () =>
          git(
            parent,
            "clone",
            "--progress",
            "--",
            `https://github.com/${config.repository}.git`,
            temp,
          ),
      ).catch((error: unknown) => {
        // The member can run the same clone again after reconnecting GitHub.
        this.grants.set(config.grantId, parent);
        throw error;
      });
      checkSession();
      await mkdir(root).catch(() => {
        throw new LocalError(
          "folder_exists",
          "The destination already exists.",
          409,
        );
      });
      try {
        await rename(temp, root);
      } catch (e) {
        await rmdir(root).catch(() => {});
        throw e;
      }
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
    this.grants.set(config.grantId, root);
    return { ...config, method: "existing" as const };
  }
  private requireIdleProject(projectId: string, excludeRunId?: string) {
    const activeRuns = this.activeAgentRuns?.(projectId, excludeRunId) ?? 0;
    if (activeRuns > 0)
      throw new LocalError(
        "agent_run_in_progress",
        activeRuns === 1
          ? "1 agent is working in this project."
          : `${activeRuns} agents are working in this project.`,
        409,
        undefined,
        undefined,
        { count: activeRuns },
      );
  }
  async command(
    name: string,
    input: unknown,
    options?: { excludeRunId?: string; exportScope?: PluginFileScope },
  ) {
    const exporting = name === fileExportCommand;
    if (exporting && !this.fileAccess)
      throw new LocalError(
        "account_required",
        "Sign in to this desktop registration.",
        401,
      );
    const mode = fileAccessMode(name);
    if (!mode || !this.fileAccess)
      return this.execute(name, input, checkSession, options);
    const { projectId, ref, refOrigin, fileSource } = project
      .extend({
        ref: z.unknown().optional(),
        refOrigin: z.unknown().optional(),
        fileSource: z.string().optional(),
      })
      .parse(input);
    if (
      mode === "write" &&
      (ref != null || refOrigin != null || fileSource === "remote")
    )
      throw new LocalError("read_only", "This file is read-only.", 403);
    // Authorization resolves the repository after each server call. For a
    // file open, use that verified folder directly until the post-read check.
    const opening =
      name === "local.files.read" ||
      name === "local.files.info" ||
      name === "local.files.chunk";
    const { m, root } = opening
      ? await this.readMapping(projectId)
      : await this.resolve(projectId);
    const fileOpen: FileOpen | undefined = opening ? { m, root } : undefined;
    const access = this.fileAccess;
    const authorize = async () => {
      await access(m, mode === "write");
      const current = await this.resolve(projectId);
      if (
        current.root !== root ||
        current.m.repository !== m.repository ||
        ((exporting || opening) &&
          (current.m.root !== m.root ||
            current.m.projectPath !== m.projectPath))
      )
        throw new LocalError(
          "repository_mismatch",
          "The connected project folder changed.",
          403,
        );
      await verifyRemote(current.m);
      checkSession();
    };
    await authorize();
    if (exporting) {
      const { exportProjectFile } = await import("./native-files.ts");
      const scope = options?.exportScope;
      if (!scope || scope.projects !== this)
        throw new LocalError("forbidden", "No active project file view.", 403);
      return exportProjectFile(root, input, authorize, scope, m);
    }
    const result = await this.execute(
      name,
      input,
      authorize,
      options,
      fileOpen,
    );
    if (mode === "read") {
      await authorize();
      await fileOpen?.confirm?.();
      checkSession();
    }
    return result;
  }
  private async execute(
    name: string,
    input: unknown,
    authorize: () => void | Promise<void>,
    commandOptions?: { excludeRunId?: string },
    fileOpen?: FileOpen,
  ) {
    const { projectId } = project.parse(input);
    const repository = async () =>
      name === "local.connectFolder"
        ? connectInput.parse(input).repository
        : (await this.resolve(projectId)).m.repository;
    return this.withGitAccount(projectId, repository, () =>
      this.runCommand(name, input, authorize, commandOptions, fileOpen),
    );
  }
  private async runCommand(
    name: string,
    input: unknown,
    authorize: () => void | Promise<void>,
    commandOptions?: { excludeRunId?: string },
    fileOpen?: FileOpen,
  ) {
    const { projectId } = project.parse(input);
    if (name === "local.connectFolder") {
      const requested = connectInput.parse(input);
      const config =
        requested.method === "clone"
          ? await this.cloneFolder(requested)
          : requested;
      const root = this.grants.get(config.grantId);
      if (!root) throw folderGrantRequired();
      this.grants.delete(config.grantId);
      if (!(await exists(root)))
        throw new LocalError("folder_missing", "Folder not found.", 404);
      if (
        (await realpath(root)) !== root ||
        (
          await git(root, "rev-parse", "--show-toplevel").catch(() => "")
        ).trimEnd() !== root
      )
        throw new LocalError(
          "invalid_folder",
          "Choose the root of the Git repository.",
        );
      if (config.projectPath) {
        const scope = safePath(root, config.projectPath);
        if (
          (await realpath(scope)) !== scope ||
          !(await stat(scope)).isDirectory()
        )
          throw new LocalError("invalid_folder", "Invalid project folder.");
      }
      const m: Mapping = {
        name: config.name,
        projectId,
        root,
        repository: config.repository,
        projectPath: config.projectPath,
        defaultBranch: await branchName(root, config.defaultBranch),
      };
      await verifyRemote(m);
      await store(this.mappingFile(projectId), m);
      return { connected: true };
    }
    if (name === "local.disconnectFolder") {
      checkSession();
      await rm(this.mappingFile(projectId), { force: true });
      return { connected: false };
    }
    const { m, root } = fileOpen ?? (await this.resolve(projectId));
    if (name === "local.getPullDiff") return pullFileDiff(m, input);
    if (
      name === "local.getBaseMerge" ||
      name === "local.startBaseMerge" ||
      name === "local.abortBaseMerge" ||
      name === "local.completeBaseMerge" ||
      name === "local.readBaseMergeFile" ||
      name === "local.writeResolution"
    ) {
      return baseMergeCommand(
        this.dir,
        m,
        name,
        input,
        authorize,
        () => this.requireIdleProject(projectId, commandOptions?.excludeRunId),
        Boolean(commandOptions?.excludeRunId),
      );
    }
    if (
      [
        "local.files.mkdir",
        "local.files.itemCount",
        "local.files.move",
        "local.files.trash",
        "local.files.restore",
        "local.files.discard",
        "local.files.reveal",
        "local.files.open",
      ].includes(name)
    )
      return fileOperation(name, root, input, authorize);
    if (name === "local.files.copyAttachment") {
      if (!this.attachmentReader)
        throw new LocalError(
          "account_required",
          "Sign in to this desktop registration.",
          401,
        );
      return copyProjectAttachment(
        root,
        input,
        this.attachmentReader,
        authorize,
      );
    }
    if (name === "local.revealFolder") {
      project.strict().parse(input);
      return revealProjectFolder(root);
    }
    if (
      name === "local.getStatus" ||
      name === "local.getFileDiff" ||
      name === "local.getDiff"
    )
      return readProjectGit(m, root, name, input);
    if (name === "local.files.listTree") {
      const base =
        (await defaultBranchTip(m.root, m, false)) ??
        ((
          await git(
            m.root,
            "rev-parse",
            "--verify",
            "--quiet",
            `refs/heads/${m.defaultBranch}^{commit}`,
          ).catch(() => "")
        ).trim() ||
          null);
      return {
        branch: await branch(m.root),
        // The last commit of the working tree, or null before the first commit.
        headSha:
          (
            await git(
              m.root,
              "rev-parse",
              "--verify",
              "--quiet",
              "HEAD^{commit}",
            ).catch(() => "")
          ).trim() || null,
        folderPath: root,
        ...(await workingTree(root, base)),
      };
    }
    if (name === "local.files.checkIgnored") {
      const { path } = z
        .object({ path: z.union([z.literal(""), relativePath]) })
        .parse(input);
      if (!path) {
        if (!m.projectPath) return { ignored: false };
        const ignored = await git(
          m.root,
          "check-ignore",
          "-q",
          "--no-index",
          "--",
          m.projectPath,
        ).then(
          () => true,
          () => false,
        );
        return { ignored };
      }
      const full = safePath(root, path);
      const info = await lstat(full).catch(() => null);
      const target = info ? path : `${path}/`;
      const ignored = await git(
        root,
        "check-ignore",
        "-q",
        "--no-index",
        "--",
        target,
      ).then(
        () => true,
        () => false,
      );
      return { ignored };
    }
    if (
      name === "local.setCurrentIssue" ||
      name === "local.clearCurrentIssue"
    ) {
      const options = z
        .object({
          issueKey: z
            .string()
            .regex(/^[a-z][a-z0-9]*-\d+$/i)
            .optional(),
          branch: assignedBranch.optional(),
          changes: z.enum(["bring", "leave"]).optional(),
        })
        .parse(input);
      const current = await branch(root);
      const target =
        name === "local.clearCurrentIssue"
          ? m.defaultBranch
          : await branchName(m.root, assignedBranch.parse(options.branch));
      if (name === "local.setCurrentIssue")
        requireIssueBranch(target, id.parse(options.issueKey), m.defaultBranch);
      // 03 BR-04, BR-05, 04 7-5: block switching while agents are working in
      // this project before closing SQLite handles or checking local changes.
      this.requireIdleProject(projectId, commandOptions?.excludeRunId);
      if (target === current) return { branch: current };
      await releaseWorkingCopySqlite(m.root);
      // SQLite's -wal, -shm and -journal files are not local changes (CF-25).
      const dirty = (await changes(m.root)).length > 0;
      if (dirty && !options.changes)
        throw new LocalError(
          "local_changes_present",
          "Choose how to handle your local changes.",
          409,
        );
      await verifyRemote(m);
      await git(m.root, "fetch", "origin");
      const local = await git(
        m.root,
        "show-ref",
        "--verify",
        "--quiet",
        `refs/heads/${target}`,
      ).then(
        () => true,
        () => false,
      );
      let saved = false;
      if (dirty && options.changes === "leave") {
        await git(
          m.root,
          "stash",
          "push",
          "-u",
          "-m",
          `work-system:${current}`,
        );
        saved = true;
      }
      try {
        await git(
          m.root,
          "switch",
          ...(local
            ? [target]
            : ["--track", "-c", target, `refs/remotes/origin/${target}`]),
        );
      } catch (err) {
        if (saved) await git(m.root, "stash", "pop", "--index");
        throw err;
      }
      const counts = (
        await git(
          m.root,
          "rev-list",
          "--left-right",
          "--count",
          `HEAD...refs/remotes/origin/${target}`,
        )
      )
        .trim()
        .split(/\s+/)
        .map(Number);
      const diverged = Boolean(counts[0] && counts[1]);
      if (!counts[0] && counts[1])
        await git(
          m.root,
          "merge",
          "--ff-only",
          `refs/remotes/origin/${target}`,
        );
      const stash = (await git(m.root, "stash", "list", "--format=%gd%x09%gs"))
        .split("\n")
        .find((s) => s.endsWith(`: work-system:${target}`))
        ?.split("\t")[0];
      if (stash) {
        const applicable = await git(
          m.root,
          "stash",
          "show",
          "--include-untracked",
          "--patch",
          "--binary",
          stash,
        );
        const temp = join(this.dir, `${randomUUID()}.patch`);
        try {
          await writeFile(temp, applicable, { mode: 0o600 });
          if (
            !(await git(m.root, "apply", "--check", temp).then(
              () => true,
              () => false,
            ))
          )
            return {
              branch: target,
              diverged,
              warning: `Couldn't restore your saved changes on ${target}.`,
            };
          try {
            await git(m.root, "stash", "pop", "--index", stash);
          } catch {
            return {
              branch: target,
              diverged,
              warning: `Couldn't restore your saved changes on ${target}.`,
            };
          }
        } finally {
          await rm(temp, { force: true });
        }
      }
      return { branch: target, diverged };
    }
    if (name === "local.cleanupMerged") {
      const options = cleanupInput.parse(input);
      const targetBranch = await branchName(m.root, options.branch);
      requireIssueBranch(targetBranch, options.issueKey, m.defaultBranch);
      const busy = () =>
        (this.activeAgentRuns?.(projectId, commandOptions?.excludeRunId) ?? 0) >
        0;
      const defer = async () => {
        const pending = await this.deferredCleanups(projectId);
        await store(this.deferredCleanupFile(projectId), [
          ...pending.filter((cleanup) => cleanup.branch !== options.branch),
          options,
        ]);
        return { outcome: "deferred" as const };
      };
      if (busy()) return defer();
      const tip = () =>
        git(m.root, "rev-parse", "--verify", `refs/heads/${targetBranch}`).then(
          (s) => s.trim(),
          () => undefined,
        );
      const original = await tip();
      if (!original) return { outcome: "already_deleted" as const };
      // MG-08.1: do not infer ancestry from the current checkout or a PR title.
      if (!(await isAncestor(m.root, original, options.headSha)))
        return { outcome: "has_unmerged_commits" as const };
      const remote = await verifyRemote(m);
      if ((await branch(m.root)) !== targetBranch) {
        if ((await tip()) !== original)
          return { outcome: "has_unmerged_commits" as const };
        if (busy()) return defer();
        await git(m.root, "branch", "-D", targetBranch);
        return { outcome: "deleted" as const };
      }
      const keepChanges = {
        outcome: "kept_dirty" as const,
        message: `${options.issueKey} was merged. Your local changes are still on ${targetBranch}`,
      };
      // Git switches the whole working copy, including paths outside a
      // project's subdirectory. Fetch can overlap an edit, commit or new run.
      if ((await changes(m.root)).length) return keepChanges;
      if (busy()) return defer();
      await releaseWorkingCopySqlite(m.root);
      const base = await fetchDefaultBranch(m.root, m, remote);
      if (busy()) return defer();
      const localBase = `refs/heads/${m.defaultBranch}`;
      const hasDefault = await git(
        m.root,
        "show-ref",
        "--verify",
        "--quiet",
        localBase,
      ).then(
        () => true,
        () => false,
      );
      // A diverged default branch cannot fast-forward. Keep the checkout.
      if (hasDefault && !(await isAncestor(m.root, localBase, base)))
        return { outcome: "has_unmerged_commits" as const };
      if ((await tip()) !== original)
        return { outcome: "has_unmerged_commits" as const };
      if ((await branch(m.root)) !== targetBranch)
        return { outcome: "checkout_changed" as const };
      if ((await changes(m.root)).length) return keepChanges;
      if (busy()) return defer();
      await git(
        m.root,
        "switch",
        ...(hasDefault
          ? [m.defaultBranch]
          : ["--track", "-c", m.defaultBranch, base]),
      );
      await git(m.root, "merge", "--ff-only", base);
      if (busy()) return defer();
      if ((await tip()) !== original)
        return { outcome: "has_unmerged_commits" as const };
      await git(m.root, "branch", "-D", targetBranch);
      return {
        outcome: "switched_and_deleted" as const,
        branch: m.defaultBranch,
        message: `${options.issueKey} was merged. Switched to ${m.defaultBranch}`,
      };
    }
    if (
      name === "local.commitAndPush" ||
      name === "local.preparePullCommit" ||
      name === "local.pushPullCommit" ||
      name === "local.preparePrivatePullCommit" ||
      name === "local.pushPrivatePullCommit"
    ) {
      await verifyRemote(m, true);
      if (name !== "local.commitAndPush") {
        const { threadId, dataTargets, draft } = z
          .object({
            threadId: id,
            expectedMemberId: id,
            dataTargets: z.array(z.uuidv7()).default([]),
            draft: z.boolean().optional(),
          })
          .parse(input);
        const selection =
          name === "local.preparePullCommit" ||
          name === "local.preparePrivatePullCommit"
            ? pullSelection.parse(input)
            : undefined;
        const restricted =
          name === "local.preparePrivatePullCommit" ||
          name === "local.pushPrivatePullCommit";
        const gate: PrivatePublicationGate | undefined = restricted
          ? async (branch, paths) => {
              if (!this.reservePrivatePublication)
                throw new LocalError(
                  "account_required",
                  "Sign in to this desktop registration.",
                  401,
                );
              const receipt = await this.reservePrivatePublication(
                projectId,
                threadId,
                branch,
                { paths, dataTargets, draft },
              );
              await authorize();
              return receipt;
            }
          : undefined;
        return privatePull(this.dir, m, root, threadId, selection, gate);
      }
      const selection = pullSelection.parse(input);
      if ((await branch(root)) !== selection.branch)
        throw new LocalError(
          "wrong_branch",
          "Switch to this issue branch first.",
          409,
        );
      const sha = await commitSelection(root, selection);
      return {
        branch: selection.branch,
        sha: await pushCommit(m, root, selection.branch, sha),
      };
    }
    const rawPath = project.extend({ path: relativePath }).parse(input).path;
    const path =
      name === "local.files.create" && !extname(rawPath)
        ? relativePath.parse(`${rawPath}.md`)
        : rawPath;
    const pinned = pinnedCommands.has(name)
      ? z.object({ ref: commitRef.nullish() }).parse(input).ref
      : undefined;
    if (pinned) {
      const result = await pinnedFileCommand(
        name,
        m,
        root,
        path,
        pinned,
        input,
        join(this.dir, "pinned-blobs"),
      );
      if (!("bytes" in result && result.bytes)) return result;
      const source = projectFileSource(
        this.dir,
        m,
        root,
        path,
        `ref:${pinned}`,
      );
      return fileContent(path, source, result.bytes);
    }
    if (
      await git(root, "check-ignore", "-q", "--", path).then(
        () => true,
        () => false,
      )
    )
      throw new LocalError("ignored_file", "File is ignored.");
    if (name === "local.files.readBundle") return readFileBundle(root, path);
    if (name === "local.files.pathInfo")
      return inspectCommentPath(root, path, input);
    if (name === "local.files.info" || name === "local.files.chunk")
      return previewCommand(name, root, path, input);
    const documentSource = async () =>
      projectFileSource(
        this.dir,
        m,
        root,
        path,
        (await branch(root)) ||
          (await git(root, "rev-parse", "HEAD")).trimEnd(),
      );
    if (name === "local.saveImage") {
      const args = z
        .object({
          source: z.string().min(1),
          ref: z.string().nullable().optional(),
          fileSource: z.enum(["local", "remote"]).optional(),
        })
        .parse(input);
      if (
        args.ref != null ||
        args.fileSource === "remote" ||
        !/\.(md|markdown)$/i.test(path)
      )
        throw new LocalError("read_only", "This document is read-only.", 403);
      return saveDocumentImage(input, this.dir, async () => {
        const { root: current } = await this.resolve(projectId);
        if (current !== root || (await documentSource()) !== args.source)
          throw new LocalError("conflict", "The document source changed.", 409);
        const absolute = safePath(root, path);
        if (
          (await realpath(absolute)) !== absolute ||
          !(await lstat(absolute)).isFile()
        )
          throw new LocalError("not_found", "Document not found.", 404);
        await authorize();
        return { path: absolute, root };
      });
    }
    if (name === "local.files.read") {
      const source = await documentSource();
      const { bytes, stamp } = await fileData(root, path);
      const confirm = async () => {
        const file = safePath(root, path);
        await verifyParent(root, file);
        const current = await lstat(file, { bigint: true }).catch(() => null);
        if (
          !current?.isFile() ||
          stamp !== fileStamp(current) ||
          source !== (await documentSource())
        )
          throw new LocalError(
            "file_changed",
            "The document source changed.",
            409,
          );
      };
      if (fileOpen) fileOpen.confirm = confirm;
      else await confirm();
      return fileContent(path, source, bytes);
    }
    if (name === "local.files.write" || name === "local.files.create") {
      const { content } = z
        .object({
          content: z
            .string()
            .refine((s) => Buffer.byteLength(s) <= 2 * 1024 * 1024),
        })
        .parse(input);
      if (
        !/\.(md|markdown)$/i.test(path) &&
        (name === "local.files.write" || content)
      )
        throw new LocalError("read_only", "Only Markdown files can be edited.");
      const file = safePath(root, path);
      if (name === "local.files.create") {
        assertPathNamesWithinLimit(path);
        await authorize();
        return withFileParents(root, path, async () => {
          await verifyParent(root, file);
          checkSession();
          const temp = join(dirname(file), `.work-system-${randomUUID()}`);
          try {
            await writeFile(temp, content, { flag: "wx", mode: 0o644 });
            checkSession();
            await authorize();
            await verifyParent(root, file);
            await link(temp, file).catch((e) => {
              if (e.code === "EEXIST")
                throw new LocalError(
                  "already_exists",
                  "A file with this name already exists.",
                  409,
                );
              throw fileSystemFailure(e);
            });
          } finally {
            await rm(temp, { force: true });
          }
          return { path, revision: hash(content) };
        });
      } else {
        await verifyParent(root, file);
        const current = await fileData(root, path);
        if (
          hash(current.bytes) !==
          z.object({ revision: z.string() }).parse(input).revision
        )
          throw new LocalError(
            "file_changed",
            "The file changed on disk. Reload before saving.",
            409,
          );
        const tmp = join(dirname(file), `.work-system-${randomUUID()}`);
        try {
          const handle = await open(tmp, "wx", current.mode);
          try {
            await handle.writeFile(content);
            await chmod(tmp, current.mode);
          } finally {
            await handle.close();
          }
          await authorize();
          if (
            (await lstat(file)).isSymbolicLink() ||
            hash((await fileData(root, path)).bytes) !== hash(current.bytes)
          )
            throw new LocalError(
              "file_changed",
              "The file changed on disk.",
              409,
            );
          const { source } = z
            .object({ source: z.string().optional() })
            .parse(input);
          if (source !== undefined && source !== (await documentSource()))
            throw new LocalError(
              "file_changed",
              "The document source changed.",
              409,
            );
          await verifyWritableFile(file);
          checkSession();
          await rename(tmp, file);
        } finally {
          await rm(tmp, { force: true });
        }
      }
      return { path, revision: hash(content) };
    }
    throw new LocalError("not_found", "Unknown command.", 404);
  }
}
