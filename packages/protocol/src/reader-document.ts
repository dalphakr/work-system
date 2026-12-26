import { z } from "zod";
import { defineCommand } from "./command.ts";
import {
  documentQueryVariables,
  listDropdownOptions,
  runDocMetric,
  runDocQuery,
} from "./doc-query.ts";
import { gitCommitSha } from "./git-ref.ts";
import { fileCommands } from "./projects.ts";

// The revision is a precondition, never a selector for a blob or a draft.
const source = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("thread"),
    threadId: z.string().min(1).max(200),
    revision: z.iso.datetime(),
  }),
  fileCommands.readAtRef.input
    .partial({ ref: true })
    .extend({ kind: z.literal("file"), revision: gitCommitSha })
    .refine(
      ({ path }) =>
        /\.(md|markdown)$/i.test(path) &&
        !/^(?:[a-z][a-z0-9+.-]*:|~\/)/i.test(path),
    )
    .refine(
      ({ ref, refOrigin }) =>
        !refOrigin || (!!ref && refOrigin.kind !== "local-head"),
    ),
]);
const request = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("query"),
    block: z.string().min(1).max(200),
    variables: documentQueryVariables.optional(),
    fresh: z.boolean().optional(),
  }),
  listDropdownOptions.input
    .pick({ inputId: true, query: true })
    .extend({ kind: z.literal("dropdown") }),
  runDocMetric.input
    .pick({ metric: true, fresh: true })
    .extend({ kind: z.literal("metric") }),
]);

export type ReaderSource = z.infer<typeof source>;
export type ReaderRequest = z.infer<typeof request>;

export const readDocumentData = defineCommand({
  name: "reader.documentData",
  description:
    "Read one declared result from a posted thread or remote Markdown file",
  input: z.strictObject({ source, request }),
  output: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("query"),
      data: runDocQuery.output.pick({
        columns: true,
        rows: true,
        truncated: true,
        branch: true,
        resultAt: true,
      }),
    }),
    z.strictObject({
      kind: z.literal("dropdown"),
      data: listDropdownOptions.output,
    }),
    z.strictObject({
      kind: z.literal("metric"),
      data: runDocMetric.output
        .pick({ label: true, value: true, resultAt: true, branch: true })
        .strip(),
    }),
  ]),
});
