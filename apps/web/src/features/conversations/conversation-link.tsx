import { useQuery } from "@tanstack/react-query";
import { conversationCommands } from "@work-system/protocol/conversations";
import { navigationCommands } from "@work-system/protocol/navigation";
import { PrivateConversationChip } from "@work-system/ui/patterns/thread/private-conversation-chip";
import type { OpenMenuTarget } from "@work-system/ui/shell/open-menu-items";
import {
  isValidElement,
  type ReactElement,
  type ReactNode,
  useEffect,
} from "react";
import { callCommand } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenLocation, ScreenProps } from "../../feature";
import { useFramePlacement } from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import { historyAccessChanged } from "../../history-access";
import { WorkspaceSaveBlocked } from "../../ipad/workspace-save-blocked";
import { LocationLink } from "../../location-link";
import { locationUrl } from "../../location-url";
import { workspaceOrigins } from "../../registered-workspaces";
import {
  type ConversationLocation,
  candidateWorkspaceLocation,
  conversationLinkResolver,
  conversationLocation,
  mayLinkConversation,
  postedDataLocation,
  threadFirstLine,
  workspaceLocation,
} from "./conversation-link-resolver";
import { key, usePeople } from "./data";
import { postAuthor } from "./post-author";
import { PostedEntityLink } from "./posted-entity-link";
import { PostedTableLink } from "./posted-table-link";
import { ThreadReferenceChip } from "./thread-reference-chip";

export { conversationLocation, mayLinkConversation };

export const workspaceConversationLinks = conversationLinkResolver({
  origin: workspaceOrigins,
  command: callCommand,
});

function linkLabel(link: ReactNode, fallback: string): ReactNode {
  if (isValidElement<{ children?: ReactNode }>(link)) {
    return (
      (link as ReactElement<{ children?: ReactNode }>).props.children ??
      fallback
    );
  }
  return link ?? fallback;
}

type Access = Pick<ScreenProps, "session" | "navigate">;
type OpenChip = {
  frame: "main" | "floating" | "drawer";
  onOpen: (target: "default" | "background") => void;
  onLongPress: () => void;
  onMenuOpen: (target: OpenMenuTarget) => void;
  onCopyLink: () => void;
};

/** The host side of MarkdownFileContext.renderConversationLink. */
export function conversationLinks(
  access: Access,
  postedDataCommand?: ScreenProps["command"],
) {
  return (target: string, link: ReactNode) => {
    const origins = workspaceOrigins();
    if (postedDataCommand) {
      const data = postedDataLocation(target, origins);
      if (data)
        return data.kind === "database-table" ? (
          <PostedTableLink session={access.session} location={data} />
        ) : (
          <PostedEntityLink
            access={{ session: access.session, command: postedDataCommand }}
            location={data}
          />
        );
    }
    const location = conversationLocation(target, origins);
    if (location) {
      return (
        <ConversationLink
          {...access}
          location={location}
          postedBody={!!postedDataCommand}
          reference={target.toLowerCase().startsWith("thread://")}
          target={target}
          link={link}
        />
      );
    }
    const internal = workspaceLocation(target, origins);
    if (internal) {
      return (
        <LocationLink
          location={internal}
          element="link"
          className="underline underline-offset-4"
        >
          {linkLabel(link, target)}
        </LocationLink>
      );
    }
    if (window.workSystemWorkspaces?.verifyOrigin) {
      const candidate = candidateWorkspaceLocation(target, origins);
      if (candidate) {
        return (
          <UnverifiedWorkspaceLink
            href={target}
            candidateOrigin={candidate.origin}
            location={candidate.location}
            navigate={access.navigate}
            link={link}
          />
        );
      }
    }
    return link;
  };
}

function UnverifiedWorkspaceLink({
  href,
  candidateOrigin,
  location,
  navigate,
  link,
}: {
  href: string;
  candidateOrigin: string;
  location: ScreenLocation;
  navigate: Access["navigate"];
  link: ReactNode;
}) {
  const toast = useFrameToastManager();
  return (
    <a
      href={href}
      className="underline underline-offset-4"
      onClick={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        const background = event.metaKey || event.ctrlKey;
        const verify = window.workSystemWorkspaces?.verifyOrigin;
        if (!verify) {
          window.open(href, "_blank", "noopener,noreferrer");
          return;
        }
        void verify(candidateOrigin)
          .then((result) => {
            if (result?.verified) {
              navigate(location, {
                element: "link",
                target: background ? "background" : undefined,
              });
            } else {
              window.open(href, "_blank", "noopener,noreferrer");
            }
          })
          .catch((error) => {
            if (error instanceof WorkspaceSaveBlocked) {
              toast?.add({ type: "error", title: error.message });
              return;
            }
            window.open(href, "_blank", "noopener,noreferrer");
          });
      }}
    >
      {linkLabel(link, href)}
    </a>
  );
}

/**
 * Keeps the link until the server says the viewer can't read the target or it
 * doesn't exist. Both give the same chip, and its stored text stays hidden.
 * A readable thread reference becomes the thread's chip (01 T-10).
 */
function ConversationLink({
  session,
  navigate,
  location,
  reference,
  postedBody,
  target,
  link,
}: Access & {
  location: ConversationLocation;
  reference: boolean;
  postedBody: boolean;
  target: string;
  link: ReactNode;
}) {
  const placement = useFramePlacement();
  const toast = useFrameToastManager();
  const access = useQuery({
    queryKey: [...key({ session }), "link-access", location.kind, location.id],
    queryFn: ({ signal }) =>
      callCommand(
        navigationCommands.checkLocations,
        { locations: [location] },
        signal,
      ),
    staleTime: 30000,
    retry: false,
  });
  const { refetch } = access;
  useEffect(() => {
    const controller = new AbortController();
    window.addEventListener(historyAccessChanged, () => void refetch(), {
      signal: controller.signal,
    });
    return () => controller.abort();
  }, [refetch]);
  const readable = access.data?.readable[0];
  if (readable === undefined) return link;
  function open(
    target: OpenMenuTarget | "background",
    gesture?: "longPress",
    bodyReference = false,
  ) {
    navigate(location, {
      element: "link",
      intent: bodyReference ? "bodyThreadReference" : undefined,
      gesture,
      target: target === "default" ? undefined : target,
    });
  }
  const chip: OpenChip = {
    frame: placement === "split" ? "main" : placement,
    onOpen: (target) => open(target),
    onLongPress: () => open("default", "longPress"),
    onMenuOpen: (target) => open(target),
    onCopyLink: () =>
      void copyText(locationUrl(location).href).catch(() =>
        toast?.add({ type: "error", title: "Couldn't copy link." }),
      ),
  };
  if (!readable) return <PrivateConversationChip {...chip} />;
  return reference ? (
    <ReadableThreadReference
      session={session}
      threadId={location.id}
      chip={chip}
      onOpenReference={(target) => open(target, undefined, postedBody)}
      link={link}
    />
  ) : (
    <LocationLink
      location={location}
      element="link"
      className="underline underline-offset-4"
    >
      {linkLabel(link, target)}
    </LocationLink>
  );
}

/** Reads the author and first line the timeline shows for the same thread. */
function ReadableThreadReference({
  session,
  threadId,
  chip,
  onOpenReference,
  link,
}: Pick<Access, "session"> & {
  threadId: string;
  chip: OpenChip;
  onOpenReference: OpenChip["onOpen"];
  link: ReactNode;
}) {
  const access = { session, command: callCommand };
  const people = usePeople(access);
  const thread = useQuery({
    queryKey: [...key(access), "thread", threadId],
    queryFn: ({ signal }) =>
      callCommand(conversationCommands.getThread, { threadId }, signal),
    staleTime: 30000,
    retry: false,
  });
  const row = thread.data?.thread;
  if (!row) return link;
  if (row.deletedAt) return <PrivateConversationChip {...chip} />;
  const author =
    row.agentPostKind === "answer" && row.authorAgent && !row.authorCloudAgent
      ? { name: row.authorAgent, isAgent: true }
      : postAuthor(row, people.data?.members, session.member);
  return (
    <ThreadReferenceChip
      {...chip}
      onOpen={onOpenReference}
      author={author}
      firstLine={threadFirstLine(row) || "Thread"}
    />
  );
}
