import { z } from "zod";
import { defineCommand } from "./command.ts";
import {
  cloudAgentAuthor,
  conversationChannel,
  threadLocationTarget,
} from "./conversations.ts";
import { rowAnchor } from "./data-channels.ts";
import { githubAuthor } from "./github-author.ts";

const id = z.string().min(1).max(200);
export const searchQueryLimit = 500;
export const searchPageSize = 20;

export function searchTerms(query: string): string[] {
  return Array.from(
    query.matchAll(/"([^"]+)"|([^\s"]+)/gu),
    (match) => match[1] ?? match[2] ?? "",
  ).filter((term) => term.trim());
}

export const searchQuery = z
  .string()
  .trim()
  .max(searchQueryLimit)
  .refine(
    (value) => Array.from(value).length >= 1 && searchTerms(value).length > 0,
    "Enter a search query.",
  );

// 05 SR-12: New Tab suggestions start at two characters.
export const searchSuggestionQuery = z
  .string()
  .trim()
  .max(searchQueryLimit)
  .refine(
    (value) => Array.from(value).length >= 2 && searchTerms(value).length > 0,
    "Enter at least two characters to search.",
  );

export const searchType = z.enum(["all", "top_level", "issue", "pr"]);
export const searchDate = z.enum(["any", "week", "month", "year"]);
export const searchSort = z.enum(["relevance", "newest", "oldest"]);

export const threadSearch = z
  .object({
    query: searchQuery,
    excludePrivateThreads: z.boolean().optional(),
    channel: id.optional(),
    project: id.optional(),
    author: id.optional(),
    type: searchType.default("all"),
    date: searchDate.default("any"),
    sort: searchSort.default("relevance"),
    offset: z.number().int().nonnegative().max(2_000_000_000).default(0),
  })
  .refine((input) => !(input.channel && input.project), {
    message: "Choose a channel or a project.",
  });

const count = {
  count: z.number().int().nonnegative().max(100),
  countCapped: z.boolean(),
};
const highlight = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
});
const person = z.object({ id, name: z.string(), email: z.email() });

import { transcriptionPost } from "./transcriptions.ts";
export const threadResult = z.object({
  transcription: transcriptionPost.optional(),
  id,
  authorId: id.nullable(),
  githubAuthor: githubAuthor.nullish(),
  authorName: z.string(),
  authorAgent: z.string().nullable(),
  authorCloudAgent: cloudAgentAuthor.nullish(),
  channelId: id,
  channelType: conversationChannel.shape.type,
  location: z.string(),
  locationTarget: threadLocationTarget.nullable().optional(),
  row_anchor: rowAnchor.optional(),
  row_deleted: z.boolean().optional(),
  publishedAt: z.string().nullable(),
  createdAt: z.string(),
  isPrivate: z.boolean(),
  snippet: z.string(),
  bodyPending: z.literal(true).optional(),
  highlights: z.array(highlight),
  parent: z
    .object({
      id,
      firstLine: z.string(),
      bodyPending: z.literal(true).optional(),
    })
    .nullable(),
  issue: z.object({ identifier: z.string(), title: z.string() }).nullable(),
  pull: z
    .object({
      title: z.string(),
      state: z.enum(["draft", "open", "closed", "merged"]),
    })
    .nullable(),
});

const channelResult = conversationChannel
  .pick({
    id: true,
    name: true,
    description: true,
    type: true,
    folderPath: true,
    isDefault: true,
    joined: true,
    memberCount: true,
  })
  .extend({
    project: z.object({ id, name: z.string(), joined: z.boolean() }).nullable(),
  });

export const searchCommands = {
  threads: defineCommand({
    name: "search.threads",
    description:
      "Search visible threads and replies by text, Issue or pull request",
    input: threadSearch,
    output: z.object({
      results: z.array(threadResult),
      nextOffset: z.number().int().nonnegative().nullable(),
      ...count,
    }),
    agentReadable: true,
  }),
  channels: defineCommand({
    name: "search.channels",
    description: "Search visible channels by name and description",
    input: z.object({ query: searchQuery }),
    output: z.object({ results: z.array(channelResult), ...count }),
    agentReadable: true,
  }),
  members: defineCommand({
    name: "search.members",
    description:
      "Search active workspace members and joined group conversations",
    input: z.object({ query: searchQuery }),
    output: z.object({
      members: z.array(person),
      groups: z.array(z.object({ id, name: z.string() })),
      ...count,
    }),
    agentReadable: true,
  }),
};

export type ThreadSearchResult = z.infer<typeof threadResult>;
