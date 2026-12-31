import type {
  ConversationNotificationEvent,
  ConversationNotification as Notice,
} from "@work-system/protocol/conversations";
import type { PushPreferences } from "@work-system/protocol/push";

const priority = new Set([
  "mention",
  "dm",
  "pr_reviewed",
  "reply",
  "thread_activity",
  "agent_run",
]);
export function allowsBanner(
  type: string,
  banner: "all" | "off" | "mentions_replies_dms",
  muted: boolean,
) {
  if (type === "reaction" || type === "share" || banner === "off") return false;
  if (muted && type !== "mention" && type !== "agent_run") return false;
  return banner === "all" || priority.has(type);
}

export function paused(prefs: PushPreferences, date: Date) {
  if (prefs.pauseUntil > date.getTime()) return true;
  if (!prefs.quietHours) return false;
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: prefs.timeZone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
  const { quietStart: start, quietEnd: end } = prefs;
  return start < end
    ? time >= start && time < end
    : time >= start || time < end;
}

// Use structured, server-produced activities. In particular, never substitute
// the original post or a tool request for an event about that post.
function eventBody(e: ConversationNotificationEvent | null) {
  if (!e) return;
  switch (e.type) {
    case "review_requested":
      return "requested your review";
    case "issue_assigned":
      return `assigned ${e.issueId} to you`;
    case "issue_status_changed":
      return `changed ${e.issueId} to ${e.status}`;
    case "agent_run":
      return {
        completed: undefined,
        waiting_approval: "needs your approval",
        waiting_input: "needs your answer",
        failed: "failed",
      }[e.state];
    case "pr_activity": {
      if (e.activity === "pushed") {
        const n = e.commits ?? 1;
        return `pushed ${n} ${n === 1 ? "commit" : "commits"}`;
      }
      if (e.activity === "review_requested")
        return e.reviewer
          ? `requested a review from ${e.reviewer}`
          : "requested a review";
      if (e.activity === "review_request_removed")
        return e.reviewer
          ? `removed the review request for ${e.reviewer}`
          : "removed a review request";
      return {
        opened: "opened a pull request",
        draft_opened: "opened a draft pull request",
        ready_for_review: "marked a pull request as ready for review",
        converted_to_draft: "converted a pull request to draft",
        force_pushed: "force-pushed the branch",
        data_updated: "updated data in the pull request",
        files_merged: "merged on GitHub. Data changes not applied yet",
        merged: "merged a pull request",
        closed: "closed a pull request",
        reopened: "reopened a pull request",
      }[e.activity];
    }
  }
}

function snippet(value: string, limit: number) {
  return Array.from(value.replace(/\s+/gu, " ").trim())
    .slice(0, limit)
    .join("");
}
export function pushContent(note: Notice, previews: boolean) {
  const fallback = {
    title: "Work System",
    body: "You have a new notification.",
  };
  // A receipt may be delivered after processing replaces its title with speech.
  if (!previews || note.thread.isPrivate || note.thread.transcription)
    return fallback;
  const actor = note.actor.agent || note.actor.name || "Work System";
  const action = eventBody(note.event);
  const title =
    note.channelType === "dm" || !note.location
      ? actor
      : `${actor} in ${note.location}`;
  return {
    title: snippet(title, 120) || fallback.title,
    body:
      snippet(action ? `${actor} ${action}` : note.excerpt, 140) ||
      fallback.body,
  };
}
