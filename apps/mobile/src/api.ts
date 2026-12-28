import type { QueryClient } from "@tanstack/react-query";
import type { accountCommands } from "@work-system/protocol/account";
import {
  type CommandDefinition,
  commandErrorResponse,
} from "@work-system/protocol/command";
import type { conversationCommands as c } from "@work-system/protocol/conversations";
import type { fileCommentCommands } from "@work-system/protocol/file-comments";
import type { z } from "zod";
import allowlist from "../public/commands.json";
import { native, type Platform } from "./native";

export type Session = z.output<typeof accountCommands.getSession.output>;
export type Identity = z.output<typeof accountCommands.signIn.output>;
export type Member = Session["member"];
export type Thread = z.output<typeof c.getThread.output>["thread"];
export type Channel = z.output<typeof c.listChannels.output>[number];
export type FeedPost = z.output<typeof c.followed.output>[number];
export type Notice = z.output<typeof c.notifications.output>[number];
export type CommandInput<D extends CommandDefinition> = z.input<D["input"]>;
export type CommandOutput<D extends CommandDefinition> = z.output<D["output"]>;

export class RequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly byteSize?: number,
  ) {
    super(message);
  }
}

export function messageOf(error: unknown) {
  return error instanceof Error && error.message
    ? error.message
    : "Something went wrong. Try again.";
}

const permitted = new Set(allowlist);

function mobileInput(name: string, input: unknown, scopedDiscussions: boolean) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  switch (name) {
    case "me.get":
      return { ...input, includeDiscussionScope: true };
    case "projects.issue.update":
      // A pull request can be linked after the last refresh. Let the server
      // check the current issue before any transition with side effects.
      if ("confirmMerges" in input || "requestId" in input) {
        throw new RequestError(
          "unsupported",
          "Merging isn't available on mobile.",
          0,
        );
      }
      if (
        "status" in input &&
        (input.status === "need_review" ||
          input.status === "completed" ||
          input.status === "closed")
      ) {
        return { ...input, issueOnly: true };
      }
      return input;
    // Filtering after pagination can leave the first visible page empty.
    // Keep the presentation-side checks for older servers too.
    case "unread.getSummary":
    case "notification.list":
    case "thread.listFollowed":
    case "thread.listSent":
    case "later.list":
    case "thread.get":
      return { ...input, excludePrivateThreads: true, excludeRunEvents: true };
    case "thread.markRead":
      // An old server cannot distinguish hidden run notices in its opaque
      // receipt list. Advance the reply cursor but never acknowledge those keys.
      return {
        ...input,
        excludePrivateThreads: true,
        excludeRunEvents: true,
        ...(!scopedDiscussions && { detailNoticeKeys: [] }),
      };
    // Older servers reject unknown keys on these strict read commands.
    // Discover support when signing in, before opening any table. Never
    // strip a flag after a failed command or downgrade an issue update.
    case "fileChannel.get":
    case "dataChannel.get":
    case "table.list":
    case "table.rows":
    case "entity.get":
      return scopedDiscussions
        ? { ...input, excludePrivateThreads: true }
        : input;
    case "thread.listInChannel":
    case "projects.issue.list":
    case "projects.issue.get":
    case "thread.listReplies":
    case "thread.listShares":
    case "thread.listFiles":
    case "file.listMentions":
    case "context.getThread":
    case "context.editThread":
    case "thread.listSentChannels":
    case "later.savedCount":
    case "search.threads":
      return { ...input, excludePrivateThreads: true };
    default:
      return input;
  }
}

/** Only the native client knows the session cookie. This class is scoped to a single registration. */
export class Workspace {
  readonly lifetime = new AbortController();
  private scoped = false;
  get scopedDiscussions() {
    return this.scoped;
  }
  expired?: () => void;
  constructor(
    readonly origin: string,
    readonly platform: Platform,
  ) {}

  get device() {
    return {
      client: "web" as const,
      deviceName:
        this.platform === "ios"
          ? "Work System on iPhone"
          : "Work System on Android",
    };
  }

  async call<D extends CommandDefinition>(
    command: D,
    input: CommandInput<D>,
    signal?: AbortSignal,
  ): Promise<CommandOutput<D>> {
    if (!permitted.has(command.name))
      throw new RequestError(
        "unsupported",
        "This action isn't available on mobile.",
        0,
      );
    const parsed = command.input.safeParse(
      mobileInput(command.name, input, this.scoped),
    );
    if (!parsed.success)
      throw new RequestError(
        "invalid_input",
        parsed.error.issues[0]?.message ?? "Check the values you entered.",
        0,
      );
    if (
      command.name === "thread.create" &&
      ((parsed.data as { visibility: string }).visibility !== "public" ||
        Object.hasOwn(parsed.data as object, "pull_request") ||
        Object.hasOwn(parsed.data as object, "review"))
    )
      throw new RequestError(
        "unsupported",
        "This conversation isn't available on mobile.",
        0,
      );
    const parent = this.lifetime.signal;
    if (parent.aborted) throw new DOMException("Signed out", "AbortError");
    const controller = new AbortController();
    const stop = () => controller.abort();
    parent.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
    try {
      const response = await native<{ status: number; body: unknown }>(
        "command",
        { origin: this.origin, name: command.name, body: parsed.data },
        controller.signal,
      );
      if (parent.aborted || signal?.aborted)
        throw new DOMException("Cancelled", "AbortError");
      if (response.status < 200 || response.status >= 300) {
        const error = commandErrorResponse.safeParse(response.body).data?.error;
        // Older servers can still return the permission-scoped read without
        // optional review metadata. Do not treat other validation errors as
        // a missing capability or generalize this to mutating commands.
        const issues = error?.details?.inputIssues;
        if (
          command.name === "pullRequest.getDataChanges" &&
          response.status === 400 &&
          error?.code === "invalid_input" &&
          (parsed.data as { includeReviewState?: boolean })
            .includeReviewState === true &&
          issues?.length === 1 &&
          issues[0]?.path === "" &&
          (parsed.data as { includeConflicts?: boolean }).includeConflicts ===
            true &&
          /^Unrecognized keys?: (?:"includeReviewState"(?:, "includeConflicts")?|"includeConflicts"(?:, "includeReviewState")?)$/.test(
            issues[0].message,
          )
        )
          throw new RequestError(
            issues[0].message.includes('"includeReviewState"')
              ? "review_summary_unsupported"
              : "conflict_summary_unsupported",
            error.message,
            response.status,
          );
        // Older servers reject the guard itself. Translate only that field
        // error for the issue editor. Never retry without the guard.
        if (
          command.name === "projects.issue.update" &&
          response.status === 400 &&
          error?.code === "invalid_input" &&
          (parsed.data as { issueOnly?: boolean }).issueOnly === true &&
          error.details?.inputIssues?.some(
            (issue) =>
              issue.path === "" &&
              issue.message === 'Unrecognized key: "issueOnly"',
          )
        )
          throw new RequestError(
            "issue_guard_unsupported",
            error.message,
            response.status,
          );
        if (error?.code === "unauthenticated" && command.name !== "auth.signIn")
          this.expired?.();
        throw new RequestError(
          error?.code ?? "http_error",
          error?.message ?? "The server couldn't complete this request.",
          response.status,
        );
      }
      const output = command.output.safeParse(response.body);
      if (!output.success)
        throw new RequestError(
          "bad_response",
          "This server returned an incompatible response.",
          0,
        );
      if (command.name === "me.get")
        this.scoped = (output.data as Session).supportsDiscussionScope === true;
      // Old entity previews contain only an ID and a first line. Without
      // visibility metadata a private post cannot be identified in that list.
      if (!this.scoped && command.name === "entity.get") {
        return { ...(output.data as object), threads: [] } as CommandOutput<D>;
      }
      if (!this.scoped && command.name === "fileChannel.get") {
        const file = output.data as CommandOutput<
          typeof fileCommentCommands.get
        >;
        return {
          ...file,
          anchors: file.anchors.filter((a) => !a.isPrivate),
        } as CommandOutput<D>;
      }
      return output.data as CommandOutput<D>;
    } finally {
      parent.removeEventListener("abort", stop);
      signal?.removeEventListener("abort", stop);
    }
  }

  dispose() {
    this.expired = undefined;
    this.lifetime.abort();
  }
}

export const refreshChat = (client: QueryClient) =>
  client.invalidateQueries({
    predicate: (query) =>
      ["chat", "search", "notes", "members"].includes(
        String(query.queryKey[0]),
      ),
  });

export function unavailable(error: unknown) {
  return (
    error instanceof RequestError &&
    (error.status === 403 ||
      error.status === 404 ||
      error.status === 401 ||
      error.code === "not_found")
  );
}
