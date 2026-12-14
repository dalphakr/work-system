import {
  attachmentRefs,
  attachments,
  channels,
  threads,
} from "@work-system/db/schema/conversations";
import { dataOnlyPulls } from "@work-system/db/schema/data-pulls";
import { fileChannels } from "@work-system/db/schema/file-comments";
import {
  projectFilePaths,
  projectIssues,
  projectPulls,
  projects as projectTable,
} from "@work-system/db/schema/projects";
import {
  navigationCommands,
  type navigationLocation,
} from "@work-system/protocol/navigation";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { visiblePost } from "../conversations/access.ts";
import { projectFileIndex } from "../plugins/file-index.ts";
import { bindProjectRef } from "../plugins/ref-origin.ts";
import { listProjects } from "../projects/access.ts";
import { GithubError } from "../projects/github.ts";
import { visibleSearchChannels } from "../search/channels.ts";

type Location = z.output<typeof navigationLocation>;
type FileLocation = Extract<Location, { projectId: string }>;
type FileScope = { pullId?: string; paths: Set<string> };
const fileScopeKey = (location: FileLocation) =>
  JSON.stringify([
    location.projectId,
    !!location.path,
    directFileComments(location),
    location.ref ?? null,
    location.refOrigin?.kind ?? null,
    location.refOrigin?.kind === "pull" ? location.refOrigin.pullId : null,
  ]);
function directFileComments(location: FileLocation) {
  return (
    location.kind === "fileComments" &&
    !!location.path &&
    !location.ref &&
    !location.refOrigin
  );
}
const addressKey = (file: FileLocation) =>
  JSON.stringify([file.projectId, file.path]);

async function commentAccess(ctx: CommandContext, files: FileLocation[]) {
  if (!files.length) return new Set<string>();
  const addresses = sql.join(
    files.map((file) => sql`(${file.projectId}::text, ${file.path}::text)`),
    sql`, `,
  );
  // Both surviving and deleted entries in the default-branch index are public
  // path history. A file channel alone can represent someone else's Private post.
  const rows = await ctx.db.execute<{ project_id: string; path: string }>(sql`
    select wanted.project_id, wanted.path
    from (values ${addresses}) as wanted(project_id, path)
    join ${projectTable} on ${projectTable.id} = wanted.project_id
      and ${projectTable.workspaceId} = ${ctx.actor.workspaceId}
    where (${projectTable.filePathsIndexed} and exists (
      select 1 from ${projectFilePaths}
      where ${projectFilePaths.projectId} = wanted.project_id
        and ${projectFilePaths.pathHash} = encode(sha256(convert_to(wanted.path, 'UTF8')), 'hex')
    )) or exists (
      select 1 from ${fileChannels}
      join ${threads} on ${threads.channelId} = ${fileChannels.channelId}
      where ${fileChannels.projectId} = wanted.project_id and ${fileChannels.path} = wanted.path
        and ${threads.parentThreadId} is null and ${threads.deletedAt} is null
        and ${visiblePost(ctx.actor.memberId)}
    )
  `);
  return new Set(rows.map((row) => JSON.stringify([row.project_id, row.path])));
}
async function fileScopes(ctx: CommandContext, files: FileLocation[]) {
  const scopes = new Map<string, FileScope | null>();
  const trees = new Map<string, Set<string>>();
  for (const location of files) {
    const scope = fileScopeKey(location);
    if (!location.path && location.kind !== "project-files") continue;
    if (scopes.has(scope)) continue;
    scopes.set(scope, null);
    if (!location.ref && location.refOrigin) continue;
    if (!location.path && !location.ref) {
      scopes.set(scope, { paths: new Set() });
      continue;
    }
    try {
      // Resolve a pinned location against its original project/PR before inspecting the tree.
      const origin = await bindProjectRef(ctx, location);
      const treeKey = JSON.stringify([
        location.projectId,
        location.ref ?? null,
      ]);
      let paths = trees.get(treeKey);
      if (!paths) {
        const tree = await projectFileIndex(
          ctx,
          location.projectId,
          location.ref,
        );
        paths = new Set();
        for (const path of tree.paths) {
          paths.add(path);
          for (
            let at = path.indexOf("/");
            at >= 0;
            at = path.indexOf("/", at + 1)
          )
            paths.add(path.slice(0, at));
        }
        trees.set(treeKey, paths);
      }
      scopes.set(scope, {
        pullId: origin?.kind === "pull" ? origin.pullId : undefined,
        paths,
      });
    } catch (e) {
      if (e instanceof GithubError) {
        if (e.upstreamStatus === 404) continue;
        throw e;
      }
      if (e instanceof CommandError && [403, 404].includes(e.status)) continue;
      if (
        directFileComments(location) &&
        e instanceof CommandError &&
        ["github_app_missing", "github_repo_not_accessible"].includes(e.code)
      )
        continue;
      throw e;
    }
  }
  return scopes;
}
export async function checkLocations(
  ctx: CommandContext,
  locations: Location[],
) {
  if (!locations.length) return { readable: [] };
  const files = locations.filter(
    (location): location is FileLocation => "projectId" in location,
  );
  const comments = files.filter(directFileComments);
  let access = await commentAccess(ctx, comments);
  const checkTree = files.filter(
    (file) => !directFileComments(file) || !access.has(addressKey(file)),
  );
  const scopes = await fileScopes(ctx, checkTree);
  if (checkTree.length && comments.length)
    access = await commentAccess(ctx, comments);
  // Read the caller's project and post visibility after any remote tree requests.
  const projects = new Set<string>();
  for (const archived of [false, true])
    for (const record of await listProjects(ctx, archived, false))
      projects.add(record.id);
  const postIds = new Set<string>();
  const channelIds = new Set<string>();
  for (const location of locations) {
    if ("replyId" in location && location.replyId)
      postIds.add(location.replyId);
    if (
      location.kind === "thread" ||
      location.kind === "issue" ||
      location.kind === "pull-request"
    )
      postIds.add(location.id);
    if (location.kind === "channel") channelIds.add(location.id);
  }
  for (const scope of scopes.values())
    if (scope?.pullId) postIds.add(scope.pullId);
  const attachmentIds = locations.flatMap((location) =>
    location.kind === "attachment" ? [location.id] : [],
  );
  const uploadRows = attachmentIds.length
    ? await ctx.db
        .select({
          id: attachments.id,
          threadId: attachments.threadId,
          root: attachments.agentThreadId,
          owner: attachments.uploaderId,
          created: attachments.createdAt,
        })
        .from(attachments)
        .where(
          and(
            eq(attachments.workspaceId, ctx.actor.workspaceId),
            inArray(attachments.id, attachmentIds),
          ),
        )
    : [];
  const linked = new Map<string, string[]>();
  const readableUploads = new Set<string>();
  for (const row of uploadRows) {
    if (row.threadId) {
      linked.set(row.id, [row.threadId]);
      postIds.add(row.threadId);
    } else if (
      !row.root &&
      row.owner === ctx.actor.memberId &&
      Date.parse(row.created) >= Date.now() - 7 * 86400000
    )
      readableUploads.add(row.id);
  }
  const shared = uploadRows.flatMap((row) =>
    row.root && row.threadId ? [row.id] : [],
  );
  if (shared.length)
    for (const row of await ctx.db
      .select()
      .from(attachmentRefs)
      .where(inArray(attachmentRefs.attachmentId, shared))) {
      linked.get(row.attachmentId)?.push(row.postId);
      postIds.add(row.postId);
    }
  const requestedPulls = locations.flatMap((l) =>
    l.kind === "pull-request" ? [l.id] : [],
  );
  const dataParents = new Map<string, string>();
  if (requestedPulls.length) {
    const records = await ctx.db
      .select({ id: dataOnlyPulls.threadId, issueId: dataOnlyPulls.issueId })
      .from(dataOnlyPulls)
      .where(inArray(dataOnlyPulls.threadId, requestedPulls));
    for (const record of records) {
      dataParents.set(record.id, record.issueId);
      postIds.add(record.issueId);
    }
  }
  const ids = [...postIds];
  const posts = ids.length
    ? await ctx.db
        .select({
          id: threads.id,
          channelId: threads.channelId,
          path: threads.path,
          kind: threads.type,
          parent: threads.parentThreadId,
          issue: projectIssues.projectId,
          pull: projectPulls.projectId,
        })
        .from(threads)
        .leftJoin(projectIssues, eq(projectIssues.threadId, threads.id))
        .leftJoin(projectPulls, eq(projectPulls.threadId, threads.id))
        .where(
          and(
            inArray(threads.id, ids),
            visiblePost(ctx.actor.memberId),
            isNull(threads.deletedAt),
          ),
        )
    : [];
  for (const post of posts) channelIds.add(post.channelId);
  const rooms = channelIds.size
    ? await visibleSearchChannels(ctx, inArray(channels.id, [...channelIds]))
    : [];
  const roomsById = new Map(rooms.map((row) => [row.id, row]));
  const visible = new Map(
    posts
      .filter((record) => roomsById.has(record.channelId))
      .map((record) => [record.id, record]),
  );
  for (const [id, refs] of linked)
    if (refs.some((ref) => visible.has(ref))) readableUploads.add(id);
  function readable(location: Location): boolean {
    if ("projectId" in location) {
      if (!projects.has(location.projectId)) return false;
      if (directFileComments(location) && access.has(addressKey(location)))
        return true;
      const scope = scopes.get(fileScopeKey(location));
      if (!scope) return false;
      if (
        scope.pullId &&
        visible.get(scope.pullId)?.pull !== location.projectId
      )
        return false;
      return location.path
        ? scope.paths.has(location.path)
        : location.kind === "project-files";
    }
    if (location.kind === "attachment") return readableUploads.has(location.id);
    if (location.replyId) {
      const reply = visible.get(location.replyId);
      if (
        !reply ||
        (location.kind === "channel"
          ? reply.channelId !== location.id
          : reply.id !== location.id && !reply.path.includes(location.id))
      )
        return false;
    }
    if (location.kind === "channel") return roomsById.has(location.id);
    if (location.kind === "project") return projects.has(location.id);
    const post = visible.get(location.id);
    if (!post) return false;
    if (location.kind === "issue")
      return (
        !!post.issue &&
        post.issue === roomsById.get(post.channelId)?.projectId &&
        projects.has(post.issue)
      );
    if (location.kind === "pull-request") {
      if (post.pull) return projects.has(post.pull);
      const issueId = dataParents.get(location.id);
      if (!issueId || post.kind !== "pr" || post.parent !== issueId)
        return false;
      const issue = visible.get(issueId);
      // DR-21 gates database details separately from the public PR thread.
      return (
        !!issue?.issue &&
        issue.channelId === post.channelId &&
        issue.issue === roomsById.get(post.channelId)?.projectId &&
        projects.has(issue.issue)
      );
    }
    return true;
  }
  return { readable: locations.map(readable) };
}
export function registerNavigation(registry: Registry) {
  registry.register(navigationCommands.checkLocations, ({ locations }, ctx) =>
    checkLocations(ctx, locations),
  );
}
