import { cloudAgentServiceNames } from "@work-system/protocol/cloud-agent-author";
import type { ConversationThread } from "@work-system/protocol/conversations";
import type { TranscriptionSpeaker } from "@work-system/protocol/transcriptions";
import { unknownSpeakerName } from "@work-system/ui/patterns/transcription/format";

export { cloudAgentServiceNames };

type Author = Pick<ConversationThread, "authorId" | "githubAuthor"> &
  Partial<
    Pick<
      ConversationThread,
      "authorAgent" | "authorCloudAgent" | "transcription"
    >
  > & { speaker?: TranscriptionSpeaker };
export type PostMember = {
  id: string;
  name: string;
  avatar?: string | null;
  active: boolean;
};

export interface PostAuthor {
  unknownSpeaker?: boolean;
  name: string;
  avatarName?: string;
  avatarSrc?: string;
  isGitHub?: boolean;
  cloudAgent?: { service: string; connectedBy: string; disconnected: boolean };
}

export function postAuthor(
  author: Author,
  members?: readonly PostMember[],
  self?: PostMember,
): PostAuthor {
  const speaker = author.transcription?.turn?.speaker ?? author.speaker;
  if (speaker) {
    const linked = speaker.memberId
      ? (members?.find((member) => member.id === speaker.memberId) ??
        (self?.id === speaker.memberId ? self : undefined))
      : undefined;
    return {
      name: speaker.name,
      avatarName: speaker.name,
      avatarSrc: linked?.avatar ?? undefined,
      unknownSpeaker: !speaker.memberId && unknownSpeakerName(speaker.name),
    };
  }
  const member =
    members?.find(({ id }) => id === author.authorId) ??
    (self?.id === author.authorId ? self : undefined);
  // A cloud Agent's post shows its alias at the time and who connected it,
  // apart from a local Agent that answers for its owner (01 T-07).
  const cloudAgent = author.authorCloudAgent;
  if (cloudAgent)
    return {
      name: author.authorAgent ?? "Agent",
      cloudAgent: {
        service: cloudAgentServiceNames[cloudAgent.service],
        connectedBy: member?.name ?? "Member",
        disconnected: cloudAgent.disconnected,
      },
    };
  if (member)
    return {
      name: member.name + (member.active ? "" : " (deactivated)"),
      avatarName: member.name,
      avatarSrc: member.avatar ?? undefined,
    };
  const external = author.authorId === null ? author.githubAuthor : undefined;
  return {
    name: external?.login ?? "Member",
    avatarSrc: external?.avatarUrl ?? undefined,
    isGitHub: !!external,
  };
}

type Reaction = ConversationThread["reactions"][number];
type Reactor = NonNullable<Reaction["people"]>[number];

function reactorAuthor(
  person: Reactor,
  members?: readonly PostMember[],
  self?: PostMember,
) {
  return postAuthor(
    {
      authorId: person.memberId,
      authorAgent: person.agent,
      authorCloudAgent: person.cloudAgent,
      githubAuthor: null,
    },
    members,
    self,
  );
}

export function threadActivities(
  thread: Pick<
    ConversationThread,
    "replyCount" | "replyAuthors" | "replyAuthorIds"
  >,
  reactions: ConversationThread["reactions"],
  members?: readonly PostMember[],
  self?: PostMember,
) {
  const authors =
    thread.replyAuthors ??
    thread.replyAuthorIds?.map((authorId) => ({
      authorId,
      speaker: undefined,
      githubAuthor: null,
      authorAgent: null,
      authorCloudAgent: null,
    })) ??
    [];
  return {
    replies: {
      count: thread.replyCount,
      people: authors.map((author) => ({
        id:
          author.speaker?.id ??
          author.authorCloudAgent?.id ??
          author.authorId ??
          author.githubAuthor?.id,
        ...postAuthor(author, members, self),
      })),
    },
    reactions: {
      count: reactions.reduce((total, reaction) => total + reaction.count, 0),
      emojis: reactions.map(({ emoji }) => emoji),
      people: [],
    },
  };
}

/** The names in an emoji's Tooltip, most recent first, the viewer as You (01 T-32). */
export function reactorNames(
  reaction: Reaction,
  members?: readonly PostMember[],
  self?: PostMember,
): string[] {
  return (reaction.people ?? []).map((person) =>
    !person.cloudAgent && person.memberId === self?.id
      ? "You"
      : reactorAuthor(person, members, self).name,
  );
}
