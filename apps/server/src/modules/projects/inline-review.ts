import { createHash } from "node:crypto";
import type { pullCommands } from "@work-system/protocol/projects";
import { z } from "zod";
import { CommandError } from "../../registry.ts";
import { type GitHubCredential, GithubError, request } from "./github.ts";

type Input = z.output<typeof pullCommands.review.input>;
export const remoteInline = z.object({
  id: z.number().int().positive(),
  node_id: z.string(),
  body: z.string(),
  path: z.string(),
  in_reply_to_id: z.number().nullish(),
  side: z.enum(["LEFT", "RIGHT"]).nullish(),
  original_line: z.number().int().positive().nullish(),
  original_commit_id: z.string(),
  diff_hunk: z.string(),
});
const review = z.object({
  id: z.number(),
  node_id: z.string().optional(),
  state: z.string(),
  commit_id: z.string().nullable().optional(),
  body: z.string().nullable(),
  user: z.object({ id: z.number() }),
});

export async function githubPages<T>(
  path: string,
  token: GitHubCredential,
  row: z.ZodType<T>,
) {
  const rows: T[] = [];
  for (let page = 1; ; page++) {
    const batch = z
      .array(row)
      .parse(
        await request(
          `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`,
          token,
        ),
      );
    rows.push(...batch);
    if (batch.length < 100) return rows;
  }
}

function commentMarker(input: Input, index: number) {
  const item = input.comments[index];
  const hash = createHash("sha256")
    .update(JSON.stringify(item))
    .digest("hex")
    .slice(0, 24);
  return `<!-- work-system-inline:${input.id}:${index}:${hash} -->`;
}

function matchComment(
  input: Input,
  index: number,
  rows: z.infer<typeof remoteInline>[],
) {
  const item = input.comments[index];
  if (!item) throw new Error("Missing inline review draft");
  const found = rows.find((row) =>
    row.body.endsWith(commentMarker(input, index)),
  );
  if (
    found &&
    (found.path !== item.path ||
      found.side !== item.side ||
      found.original_line !== item.line ||
      found.original_commit_id !== (item.headSha ?? input.headSha))
  ) {
    throw new CommandError(
      "inline_anchor_changed",
      "GitHub returned a different original line for this comment.",
      409,
    );
  }
  return found;
}

async function readReviewComments(
  input: Input,
  reviewPath: string,
  pullCommentsPath: string,
  token: GitHubCredential,
) {
  const rows = await githubPages(reviewPath, token, remoteInline);
  const markers = input.comments.map((_, index) => commentMarker(input, index));
  const incomplete = new Set(
    rows
      .filter(
        (row) =>
          (!row.side || !row.original_line) &&
          markers.some((marker) => row.body.endsWith(marker)),
      )
      .map(({ id }) => id),
  );
  if (!incomplete.size) return rows;

  // GitHub's review-scoped listing can omit the original line and side.
  // Complete only comments already identified by this review and request.
  const full = new Map(
    (await githubPages(pullCommentsPath, token, remoteInline))
      .filter((row) => incomplete.has(row.id))
      .map((row) => [row.id, row]),
  );
  return rows.map((row) => {
    if (!incomplete.has(row.id)) return row;
    const comment = full.get(row.id);
    if (!comment?.side || !comment.original_line)
      throw new CommandError(
        "inline_comment_unavailable",
        "GitHub has not returned the submitted comment yet. Retry the review.",
        502,
      );
    return {
      ...row,
      side: row.side ?? comment.side,
      original_line: row.original_line ?? comment.original_line,
    };
  });
}

export function reviewAlreadySubmitted() {
  return new CommandError(
    "review_already_submitted",
    "This review was already sent with different content. Send again to submit this draft as a new review.",
    409,
  );
}

export async function submitGithubReview(
  input: Input,
  path: string,
  token: GitHubCredential,
  githubUserId: string,
  current: { head: { sha: string }; state: string; node_id: string },
  sign: (body: string) => string,
  dataCommentSuffix?: string,
  existingGithubId?: string,
  githubVerdict: Input["verdict"] = input.verdict,
) {
  const marker = `<!-- work-system-review:${input.id} -->`;
  if (Boolean(input.dataComments?.length) !== Boolean(dataCommentSuffix))
    throw new CommandError(
      "invalid_input",
      "Confirm the data comments before sending this review.",
    );
  // Keep private anchors and comment text out of both the remote body and
  // guessable content fingerprints. Existing file-only receipts remain valid.
  const signature = createHash("sha256")
    .update(
      dataCommentSuffix ? sign(JSON.stringify(input)) : JSON.stringify(input),
    )
    .digest("hex");
  const display = dataCommentSuffix
    ? [input.body, dataCommentSuffix].filter(Boolean).join("\n\n")
    : input.body;
  const legacy = `${display}\n\n<!-- work-system-review-content:${signature} -->\n${marker}`;
  const body = sign(legacy);
  let saved = (await githubPages(path, token, review)).find(
    (r) => r.body?.endsWith(marker) && String(r.user.id) === githubUserId,
  );
  if (existingGithubId !== undefined) {
    const submittedState = {
      approve: "APPROVED",
      request_changes: "CHANGES_REQUESTED",
      comment: "COMMENTED",
    }[githubVerdict];
    if (
      !saved ||
      String(saved.id) !== existingGithubId ||
      ![submittedState, "DISMISSED"].includes(saved.state.toUpperCase())
    )
      throw new CommandError(
        "review_receipt_unavailable",
        "Couldn't verify the earlier review on GitHub. Try again.",
        409,
      );
    if (
      (saved.body !== body && saved.body !== legacy) ||
      saved.commit_id !== input.headSha
    )
      throw reviewAlreadySubmitted();
  }
  if (saved && saved.body !== body && saved.body !== legacy) {
    if (saved.state.toUpperCase() !== "PENDING") throw reviewAlreadySubmitted();
    // A failed attempt may have left our pending draft on an older head.
    // Only replace it when the human is submitting the current revision.
    if (current.head.sha === input.headSha) {
      await request(`${path}/${saved.id}`, token, "DELETE");
      saved = undefined;
    }
  }
  const pending = saved?.state.toUpperCase() === "PENDING";
  const event = githubVerdict.toUpperCase();
  if (!saved || pending) {
    if (current.head.sha !== input.headSha)
      throw new CommandError(
        "head_changed",
        "Refresh the pull request before submitting.",
        409,
      );
    if (current.state === "closed" && input.verdict !== "comment")
      throw new CommandError(
        "pull_closed",
        "You can only comment on a closed or merged pull request.",
        409,
      );
  }
  const drafts = input.comments.map((item, index) => ({
    item,
    index,
    body: `${item.body}\n\n${commentMarker(input, index)}`,
  }));
  const historical = drafts.filter(
    ({ item }) => item.headSha && item.headSha !== input.headSha,
  );
  if (historical.some(({ item }) => !item.diffPosition))
    throw new CommandError(
      "inline_position_missing",
      "This older comment needs its original diff position.",
      409,
    );
  const staged = historical.length > 0;
  const created =
    saved ??
    z.object({ id: z.number(), node_id: z.string().optional() }).parse(
      await request(path, token, "POST", {
        commit_id: input.headSha,
        body,
        ...(staged ? {} : { event }),
        comments: drafts
          .filter(({ item }) => !item.headSha || item.headSha === input.headSha)
          .map(({ item, body }) => ({
            path: item.path,
            line: item.line,
            side: item.side,
            body,
          })),
      }),
    );
  const endpoint = `${path}/${created.id}`;
  const readComments = () =>
    readReviewComments(
      input,
      `${endpoint}/comments`,
      `${path.slice(0, -"/reviews".length)}/comments`,
      token,
    );
  let rows = drafts.length ? await readComments() : [];
  if (pending || (staged && !saved)) {
    try {
      if (!created.node_id)
        throw new CommandError(
          "github_error",
          "GitHub did not identify the pending review.",
          502,
        );
      for (const { item, index, body } of historical) {
        if (matchComment(input, index, rows)) continue;
        const response = z
          .object({
            errors: z.array(z.object({ message: z.string() })).optional(),
            data: z
              .object({
                addPullRequestReviewComment: z
                  .object({ comment: z.object({ id: z.string() }) })
                  .nullable(),
              })
              .nullish(),
          })
          .parse(
            await request("/graphql", token, "POST", {
              query: `mutation OriginalReviewComment($input: AddPullRequestReviewCommentInput!) {
            addPullRequestReviewComment(input:$input) { comment { id } }
          }`,
              variables: {
                input: {
                  pullRequestId: current.node_id,
                  pullRequestReviewId: created.node_id,
                  commitOID: item.headSha,
                  path: item.path,
                  position: item.diffPosition,
                  body,
                },
              },
            }),
          );
        if (
          response.errors?.length ||
          !response.data?.addPullRequestReviewComment
        )
          throw new CommandError(
            "inline_anchor_rejected",
            response.errors?.[0]?.message ??
              "GitHub rejected the original comment position.",
            409,
          );
      }
      rows = await readComments();
      if (
        rows.length !== drafts.length ||
        drafts.some(({ index }) => !matchComment(input, index, rows))
      )
        throw new CommandError(
          "inline_anchor_changed",
          "GitHub could not verify every original comment position.",
          409,
        );
      const latest = z
        .object({ head: z.object({ sha: z.string() }) })
        .parse(await request(path.slice(0, -"/reviews".length), token));
      if (latest.head.sha !== input.headSha)
        throw new CommandError(
          "head_changed",
          "Refresh the pull request before submitting.",
          409,
        );
      await request(`${endpoint}/events`, token, "POST", { event, body });
    } catch (error) {
      // An ambiguous transport failure can mean the review was already submitted.
      // Only discard our own pending review after a definitive rejection.
      if (
        (error instanceof CommandError && error.status === 409) ||
        (error instanceof GithubError && error.upstreamStatus === 422)
      )
        await request(endpoint, token, "DELETE");
      throw error;
    }
  }
  const comments = drafts.map(({ index }) => {
    const row = matchComment(input, index, rows);
    if (!row)
      throw new CommandError(
        "inline_comment_unavailable",
        "GitHub has not returned the submitted comment yet. Retry the review.",
        502,
      );
    return row;
  });
  return { id: created.id, comments };
}
