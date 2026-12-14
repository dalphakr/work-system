import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useMemo } from "react";
import { z } from "zod";
import { requestCommandOutput } from "../../api";
import type { Navigate, Session } from "../../feature";
import { FileMentionsProvider } from "../../file-mentions/provider";
import { useFramePlacement } from "../../frame-header";
import {
  useWorkspaceOrigins,
  workspaceOrigin,
} from "../../registered-workspaces";
import {
  conversationLinks,
  workspaceConversationLinks,
} from "../conversations/conversation-link";
import { key as conversationKey } from "../conversations/data";
import {
  type MentionMember,
  memberMentionResolver,
  useCachedQueryData,
} from "../conversations/markdown-helpers";
import { msg, type Project, projectInfo } from "./client";
import { type listing, readPreview } from "./file-data";
import { handleFileAction } from "./file-navigation";
import { useRecentFiles } from "./recent-files";

export function DocumentMentions({
  session,
  project,
  path,
  data,
  navigate,
  onError,
  children,
}: {
  session: Session;
  project: Project;
  path: string;
  data: Awaited<ReturnType<typeof listing>>;
  navigate: Navigate;
  onError: (error: string) => void;
  children: ReactNode;
}) {
  const placement = useFramePlacement();
  const verifiedOrigins = useWorkspaceOrigins();
  const recentFiles = useRecentFiles(session, project.id);
  const cachedPeople = useCachedQueryData<{ members: MentionMember[] }>([
    ...conversationKey({ session }),
    "members",
  ]);
  const resolveMemberMention = useMemo(
    () => memberMentionResolver(cachedPeople?.members, session.member),
    [cachedPeople?.members, session.member],
  );
  const visible = useQuery({
    queryKey: [
      "file-mention-projects",
      session.workspace.id,
      session.member.id,
    ],
    queryFn: async ({ signal }) =>
      (
        await requestCommandOutput(
          z.object({ projects: z.array(projectInfo) }),
          "projects.browse",
          {},
          signal,
        )
      ).projects,
  });
  const deleted = new Set(
    data.changes.filter((c) => c.status === "deleted").map((c) => c.path),
  );
  const paths = data.paths.filter((p) => !p.endsWith("/") && !deleted.has(p));
  const sources = [
    project,
    ...(visible.data ?? []).filter((other) => other.id !== project.id),
  ].map((other) => ({
    projectId: other.id,
    name: other.name,
    identifier: other.identifier,
    repository: other.repository,
    paths: other.id === project.id ? paths : [],
  }));
  return (
    <FileMentionsProvider
      origin={workspaceOrigin()}
      verifiedOrigins={verifiedOrigins}
      currentProjectId={project.id}
      documentPath={path}
      localRoot={data.local ? data.folderPath : undefined}
      sources={sources}
      recentFiles={recentFiles}
      allowDrawer={placement !== "drawer"}
      resolveMemberMention={resolveMemberMention}
      renderConversationLink={conversationLinks({ session, navigate })}
      resolveConversationLink={workspaceConversationLinks}
      readProjectText={async (file, signal) => {
        if (!paths.includes(file.path))
          throw new Error("The file isn't in this project.");
        const preview = await readPreview(
          data.local,
          file.projectId,
          file.path,
          signal,
        );
        if (preview.kind !== "text") throw new Error("The file isn't text.");
        return preview.content;
      }}
      onFileAction={(file, action) => {
        const target = sources.find(
          (other) => other.projectId === file.projectId,
        );
        if (target)
          void handleFileAction(
            navigate,
            target.identifier,
            file,
            action,
          ).catch((error) => onError(msg(error)));
      }}
    >
      {children}
    </FileMentionsProvider>
  );
}
