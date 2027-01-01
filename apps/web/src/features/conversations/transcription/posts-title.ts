import type { ConversationThread } from "@work-system/protocol/conversations";

// The server may still carry the receipt text while a result is pending.
// The same words can be a real title or an ordinary message.
export function isRecordingPlaceholder(
  post: Pick<ConversationThread, "id" | "body" | "transcription">,
) {
  return (
    post.transcription?.rootId === post.id &&
    post.transcription.status !== "ready" &&
    post.body === "Transcribed conversation"
  );
}
