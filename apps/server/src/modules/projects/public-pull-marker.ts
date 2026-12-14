import { createHmac } from "node:crypto";
import type { SelectedFileMention } from "@work-system/protocol/projects";
import { z } from "zod";

const suffix =
  /\n\n<!-- work-system-open:([a-f0-9-]{36}):(channel:)?(?:files-([a-f0-9]{64}):)?(?:data-([a-f0-9]{64}):)?[a-f0-9]{64} -->$/i;
type Identity = {
  projectId: string;
  issueId: string;
  githubId: string;
  memberId: string;
};

export function selectionReceipt(
  key: string,
  id: string,
  selections?: SelectedFileMention[],
) {
  if (!selections?.length) return undefined;
  const entries = selections
    .toSorted((a, b) => a.ordinal - b.ordinal)
    .map(({ ordinal, projectId, path, line }) => [
      ordinal,
      projectId,
      path,
      line ?? null,
    ]);
  return createHmac("sha256", key)
    .update(JSON.stringify([id, entries]))
    .digest("hex");
}

export function publicPullMarker(
  key: string,
  who: Identity,
  id: string,
  sendToChannel = false,
  fileReceipt?: string,
  dataReceipt?: string,
) {
  // Keep the original signed representation for ordinary and pre-existing replies.
  const fields = [who.projectId, who.issueId, who.githubId, who.memberId, id];
  if (sendToChannel) fields.push("channel");
  if (fileReceipt) fields.push(fileReceipt);
  if (dataReceipt) fields.push("data:" + dataReceipt);
  const signature = createHmac("sha256", key)
    .update(JSON.stringify(fields))
    .digest("hex");
  return `\n\n<!-- work-system-open:${id}:${sendToChannel ? "channel:" : ""}${fileReceipt ? `files-${fileReceipt}:` : ""}${dataReceipt ? `data-${dataReceipt}:` : ""}${signature} -->`;
}

// Recover the original request and its feed choice after a lost GitHub response.
export function readPublicPullMarker(body: string, key: string, who: Identity) {
  const match = suffix.exec(body);
  const id = match?.[1];
  const sendToChannel = !!match?.[2];
  if (
    id &&
    z.uuid().safeParse(id).success &&
    body.endsWith(
      publicPullMarker(key, who, id, sendToChannel, match?.[3], match?.[4]),
    )
  )
    return {
      id,
      sendToChannel,
      fileReceipt: match?.[3],
      ...(match?.[4] && { dataReceipt: match[4] }),
    };
}

export function publicPullBody(body: string, id: string) {
  const match = suffix.exec(body);
  return match?.[1] === id ? body.slice(0, match.index) : body;
}
