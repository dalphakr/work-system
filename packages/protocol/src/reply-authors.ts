import type { ConversationThread } from "./conversations.ts";

type ReplyAuthor = NonNullable<ConversationThread["replyAuthors"]>[number];

/** Older aggregates contain member IDs or unqualified agent attribution.
 * Only the answer marker distinguishes a local agent from its owner. */
export function replyIdentities(
  thread: Pick<ConversationThread, "replyAuthors" | "replyAuthorIds">,
) {
  const authors: ReplyAuthor[] =
    thread.replyAuthors ??
    thread.replyAuthorIds?.map((authorId) => ({
      authorId,
      githubAuthor: null,
      authorAgent: null,
      authorCloudAgent: null,
    })) ??
    [];
  return authors.slice(0, 3).map((author) => {
    const { speaker, authorCloudAgent, authorId, githubAuthor } = author;
    const local =
      !speaker && !authorCloudAgent && author.agentPostKind === "answer";
    const identity = speaker
      ? ["speaker", speaker.id]
      : authorCloudAgent
        ? ["cloud", authorCloudAgent.id]
        : local
          ? ["local", authorId, author.authorAgent]
          : githubAuthor
            ? ["github", githubAuthor.id, authorId]
            : ["member", authorId];
    return { id: JSON.stringify(identity), local, author };
  });
}
