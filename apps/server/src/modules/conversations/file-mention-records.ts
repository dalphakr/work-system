import { createHash } from "node:crypto";
import { agentRuns } from "@work-system/db/schema/agent-runs";
import { threadFileMentions as mentions } from "@work-system/db/schema/file-comments";
import {
  fileMentionTokens,
  type FileMentionToken as Token,
} from "@work-system/markdown/file-mentions";
import {
  fileFragmentPosition,
  matchWikiPath,
} from "@work-system/markdown/syntax";
import type { SelectedFileMention } from "@work-system/protocol/conversations";
import { matchingProjectFileTypes } from "@work-system/protocol/plugins";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { type CommandContext, CommandError } from "../../registry.ts";
import { wikiAliasReader } from "../../wiki-aliases.ts";
import { requests } from "../account/request.ts";
import { projectFileIndex } from "../plugins/file-index.ts";
import { listActiveFileTypes } from "../plugins/releases.ts";
import { listProjects } from "../projects/access.ts";
import {
  listRepositoryTree,
  regular,
  treeReader,
} from "../projects/file-tree.ts";
import { githubApp, installationToken, request } from "../projects/github.ts";

type Stored = typeof mentions.$inferSelect;
const invalid = () =>
  new CommandError(
    "invalid_input",
    "File mention does not match an accessible project file reference.",
  );
function fileTokens(body: string) {
  return fileMentionTokens(body, requests.getStore()?.origin);
}

function lineFor(token: Token, path: string) {
  return (
    token.line ??
    (token.bareWikiTarget
      ? fileFragmentPosition(token.bareWikiTarget, path).line
      : undefined)
  );
}

async function mentionResolver(ctx: CommandContext) {
  const projects = [
    ...(await listProjects(ctx, false, false)),
    ...(await listProjects(ctx, true, false)),
  ];
  const trees = new Map<string, string[] | null>();
  let types: Awaited<ReturnType<typeof listActiveFileTypes>> | undefined;
  async function aliasSource(projectId: string) {
    const { paths, commit } = await projectFileIndex(ctx, projectId);
    const aliases = await wikiAliasReader(ctx, projectId, commit, paths);
    // Posted tokens have no parent document. FM-07 ranks all candidates by
    // path length, then lexical order, regardless of the source of the match.
    let ranked: string[] | undefined;
    async function matchBare(name: string) {
      ranked ??= paths.toSorted(
        (a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0),
      );
      const folded = name.toLowerCase();
      for (const path of ranked) {
        if (matchWikiPath(name, [path])) return path;
        const names = await aliases(path);
        if (names.some((alias) => alias.toLowerCase() === folded)) return path;
      }
    }
    return { paths, aliases, matchBare };
  }
  const snapshots = new Map<
    string,
    Awaited<ReturnType<typeof aliasSource>> | null
  >();
  async function snapshot(projectId: string) {
    if (!snapshots.has(projectId)) {
      try {
        snapshots.set(projectId, await aliasSource(projectId));
      } catch (error) {
        if (!(error instanceof CommandError)) throw error;
        snapshots.set(projectId, null);
      }
    }
    return snapshots.get(projectId);
  }
  async function pathsFor(project: (typeof projects)[number]) {
    const cached = trees.get(project.id);
    if (cached !== undefined) return cached;
    try {
      const credential = await installationToken(
        await githubApp(ctx, project.repository),
      );
      const read = treeReader((suffix) =>
        request(`/repos/${project.repository}/git/${suffix}`, credential),
      );
      const { entries } = await listRepositoryTree(read, project.defaultBranch);
      const paths = entries.filter(regular).map((e) => e.path);
      trees.set(project.id, paths);
      return paths;
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
      trees.set(project.id, null);
      return null;
    }
  }
  function projectFor(
    token: Token,
    channelProject: string | null,
    selected?: string,
  ) {
    return projects.find((p) =>
      token.project
        ? p.id === token.project || p.identifier === token.project
        : p.id === (channelProject ?? selected),
    );
  }
  return {
    projects: new Map(projects.map((p) => [p.id, p])),
    async selected(
      token: Token,
      channelProject: string | null,
      entry: SelectedFileMention,
      saved?: Stored,
    ) {
      const p = projectFor(token, channelProject, entry.projectId);
      const line = lineFor(token, entry.path);
      if (
        p?.id !== entry.projectId ||
        (entry.line !== undefined && line !== undefined && entry.line !== line)
      )
        throw invalid();
      // A previously bound occurrence survives a later change to the document aliases.
      const retainedChoice =
        saved?.token === token.key &&
        saved.projectId === p.id &&
        saved.path === entry.path &&
        saved.line === (entry.line ?? line ?? null);
      let matches = token.wiki
        ? matchWikiPath(token.path, [entry.path]) === entry.path
        : token.path === entry.path;
      if (
        !retainedChoice &&
        !matches &&
        token.wiki &&
        token.bareWikiTarget &&
        /\.(md|markdown)$/i.test(entry.path)
      ) {
        const tree = await snapshot(p.id);
        if (tree?.paths.includes(entry.path)) {
          const names = await tree.aliases(entry.path);
          matches =
            matchWikiPath(
              token.path,
              [entry.path],
              undefined,
              new Map([[entry.path, names]]),
            ) === entry.path;
        }
      }
      if (!matches && !retainedChoice) throw invalid();
      return {
        projectId: p.id,
        path: entry.path,
        line: entry.line ?? line ?? null,
      };
    },
    async workspaceFolder(token: Token) {
      const extension = /\.([a-z0-9]{1,20})$/i
        .exec(token.path)?.[1]
        ?.toLowerCase();
      if (!extension || token.project || token.absoluteLocalPath) return null;
      types ??= await listActiveFileTypes(ctx);
      const folderTypes = types.filter(
        (t) => t.kind === "folder" && t.extension === extension,
      );
      if (!folderTypes.length) return null;
      let match: string | undefined;
      for (const project of projects) {
        const paths = await pathsFor(project);
        // An unread tree could contain the same path. Never guess a project.
        if (!paths || paths.includes(token.path)) return null;
        if (!paths.some((path) => path.startsWith(`${token.path}/`))) continue;
        if (
          match ||
          !matchingProjectFileTypes(folderTypes, token.path, "folder", paths)
            .length
        )
          return null;
        match = project.id;
      }
      return match ? { projectId: match, path: token.path, line: null } : null;
    },
    async fallback(token: Token, channelProject: string | null) {
      const project = projectFor(token, channelProject);
      if (!project) return null;
      let path = token.path;
      if (token.wiki) {
        const tree = token.bareWikiTarget
          ? await snapshot(project.id)
          : undefined;
        const matched = tree
          ? await tree.matchBare(path)
          : matchWikiPath(path, (await pathsFor(project)) ?? []);
        if (!matched) return null;
        path = matched;
      }
      return {
        projectId: project.id,
        path,
        line: lineFor(token, path) ?? null,
      };
    },
  };
}

// Match untouched source on either side of the edit before matching moved
// occurrences. Removing one of two identical labels must keep the survivor.
function retained(
  oldBody: string,
  body: string,
  old: Token[],
  next: Token[],
  rows: Stored[],
) {
  let prefix = 0,
    suffix = 0;
  while (
    prefix < oldBody.length &&
    prefix < body.length &&
    oldBody[prefix] === body[prefix]
  )
    prefix++;
  while (
    suffix < oldBody.length - prefix &&
    suffix < body.length - prefix &&
    oldBody.at(-suffix - 1) === body.at(-suffix - 1)
  )
    suffix++;
  const byOffset = new Map(old.map((t, i) => [t.start, i]));
  const byOrdinal = new Map(rows.map((r) => [r.ordinal, r]));
  const matched = new Map<number, Stored>(),
    used = new Set<number>();
  const keep = (i: number, j: number | undefined) => {
    if (j === undefined || used.has(j)) return;
    const row = byOrdinal.get(j);
    if (!row || row.token !== next[i]?.key || old[j]?.key !== row.token) return;
    used.add(j);
    matched.set(i, row);
  };
  for (const [i, t] of next.entries()) {
    if (t.start < prefix) keep(i, byOffset.get(t.start));
    else if (t.start >= body.length - suffix)
      keep(i, byOffset.get(t.start + oldBody.length - body.length));
  }
  const remaining = new Map<string, number[]>(),
    pending = new Map<string, number[]>();
  function group(map: Map<string, number[]>, key: string, index: number) {
    const group = map.get(key);
    if (group) group.push(index);
    else map.set(key, [index]);
  }
  old.forEach((t, i) => {
    if (!used.has(i)) group(remaining, t.key, i);
  });
  next.forEach((t, i) => {
    if (!matched.has(i)) group(pending, t.key, i);
  });
  for (const [key, indices] of pending) {
    const candidates = remaining.get(key);
    if (candidates?.length === indices.length)
      for (const [k, i] of indices.entries()) keep(i, candidates[k]);
  }
  return matched;
}

export async function saveFileMentions(
  ctx: CommandContext,
  threadId: string,
  projectId: string | null,
  body: string,
  selected: SelectedFileMention[] | undefined,
  oldBody?: string,
  replay = false,
) {
  if (replay && !selected?.length) return false;
  const tokens = fileTokens(body);
  if (
    !tokens.length &&
    !selected?.length &&
    (oldBody === undefined || !fileTokens(oldBody).length)
  )
    return false;
  const where = eq(mentions.threadId, threadId);
  const prior =
    oldBody === undefined && !replay
      ? []
      : await ctx.db
          .select()
          .from(mentions)
          .where(where)
          .orderBy(mentions.ordinal);
  const resolver = await mentionResolver(ctx);
  const keep =
    oldBody !== undefined
      ? retained(oldBody, body, fileTokens(oldBody), tokens, prior)
      : new Map<number, Stored>(
          replay ? prior.map((row) => [row.ordinal, row]) : [],
        );
  const choices = new Map<
    number,
    NonNullable<Awaited<ReturnType<typeof resolver.fallback>>>
  >();
  for (const item of selected ?? []) {
    const token = tokens[item.ordinal];
    if (!token) throw invalid();
    const target = await resolver.selected(
        token,
        projectId,
        item,
        keep.get(item.ordinal),
      ),
      already = choices.get(item.ordinal);
    if (
      already &&
      (already.projectId !== target.projectId ||
        already.path !== target.path ||
        already.line !== target.line)
    )
      throw invalid();
    choices.set(item.ordinal, target);
  }
  if (replay) {
    for (const [ordinal, target] of choices) {
      const row = prior.find((r) => r.ordinal === ordinal);
      if (
        !row ||
        row.token !== tokens[ordinal]?.key ||
        row.projectId !== target.projectId ||
        row.path !== target.path ||
        row.line !== target.line
      )
        throw new CommandError(
          "conflict",
          "Message ID has different file mentions.",
          409,
        );
    }
    return false;
  }
  const rows: Stored[] = [];
  const bodyHash = createHash("sha256").update(body).digest("hex");
  for (const [ordinal, token] of tokens.entries()) {
    const target =
      choices.get(ordinal) ??
      keep.get(ordinal) ??
      (!projectId &&
      !token.project &&
      token.wiki &&
      body.startsWith("![[", token.start)
        ? await resolver.workspaceFolder(token)
        : await resolver.fallback(token, projectId));
    rows.push({
      threadId,
      ordinal,
      token: token.key,
      bodyHash,
      projectId: target?.projectId ?? null,
      path: target?.path ?? null,
      line: target?.line ?? null,
    });
  }
  if (
    prior.length === rows.length &&
    rows.every(
      (r, i) =>
        r.bodyHash === prior[i]?.bodyHash &&
        r.token === prior[i]?.token &&
        r.ordinal === prior[i]?.ordinal &&
        r.projectId === prior[i]?.projectId &&
        r.path === prior[i]?.path &&
        r.line === prior[i]?.line,
    )
  )
    return false;
  if (prior.length) await ctx.db.delete(mentions).where(where);
  // Stay below PostgreSQL's Bind parameter limit even for a large Markdown body.
  for (let i = 0; i < rows.length; i += 1000)
    await ctx.db.insert(mentions).values(rows.slice(i, i + 1000));
  return true;
}

type FilePost = {
  id: string;
  body: string;
  projectId?: string | null;
  agentPostKind?: string | null;
};
type VisibleMention = SelectedFileMention & { project: string };

// Only pass posts authorized for the current caller. An inaccessible stored
// target must never fall through to an identically named visible file.
export async function readableFileMentions(
  ctx: CommandContext,
  posts: FilePost[],
  legacy = false,
) {
  const result = new Map<string, VisibleMention[]>();
  const candidates = posts.filter(
    (p) =>
      p.body.includes("[") || p.body.includes("【") || p.body.includes("<"),
  );
  if (!candidates.length) return result;
  const byPost = new Map<string, Map<number, Stored>>();
  const runProjects = new Map<string, string>();
  for (let i = 0; i < candidates.length; i += 1000) {
    const batch = candidates.slice(i, i + 1000);
    const answers = batch
      .filter((p) => p.agentPostKind === "answer")
      .map((p) => p.id);
    if (answers.length) {
      const bindings = await ctx.db
        .select({
          answerId: agentRuns.answerId,
          projectId: agentRuns.projectId,
        })
        .from(agentRuns)
        .where(
          and(
            eq(agentRuns.workspaceId, ctx.actor.workspaceId),
            eq(agentRuns.retired, false),
            isNotNull(agentRuns.projectId),
            inArray(agentRuns.answerId, answers),
          ),
        );
      for (const r of bindings)
        if (r.projectId) runProjects.set(r.answerId, r.projectId);
    }
    const rows = await ctx.db
      .select()
      .from(mentions)
      .where(
        inArray(
          mentions.threadId,
          batch.map((p) => p.id),
        ),
      );
    for (const row of rows) {
      const entries = byPost.get(row.threadId);
      if (entries) entries.set(row.ordinal, row);
      else byPost.set(row.threadId, new Map([[row.ordinal, row]]));
    }
  }
  if (!legacy && !byPost.size && !runProjects.size) return result;
  const resolver = await mentionResolver(ctx);
  for (const post of candidates) {
    const runProject = runProjects.get(post.id);
    if (!legacy && !byPost.has(post.id) && !runProject) continue;
    const visible: VisibleMention[] = [];
    for (const [ordinal, t] of fileTokens(post.body).entries()) {
      if (post.agentPostKind === "answer" && t.absoluteLocalPath) continue;
      const saved = byPost.get(post.id)?.get(ordinal);
      let file: Pick<Stored, "projectId" | "path" | "line"> | null = null;
      if (runProject && !t.wiki && !t.project)
        file = { projectId: runProject, path: t.path, line: t.line ?? null };
      else if (saved?.token === t.key) file = saved;
      else if (legacy)
        file = await resolver.fallback(t, post.projectId ?? null);
      const project = file?.projectId && resolver.projects.get(file.projectId);
      if (project && file?.path)
        visible.push({
          ordinal,
          projectId: project.id,
          project: project.name,
          path: file.path,
          ...(file.line != null && { line: file.line }),
        });
    }
    if (visible.length) result.set(post.id, visible);
  }
  return result;
}
