import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

type Source = {
  pullId: string;
  kind: "review" | "review_comment" | "issue_comment";
  githubId: string;
  memberId: string;
};
const header =
  /^<!-- work-system-discussion:([A-Za-z0-9_-]+):([a-f0-9]{64}) -->\n/;
const address = z.tuple([
  z.string().min(1).max(160),
  z.string().min(1).max(160),
]);

function signature(key: string, source: Source, target: string, body: string) {
  return createHmac("sha256", key)
    .update(
      JSON.stringify([
        source.kind,
        source.pullId,
        source.githubId,
        source.memberId,
        target,
        body,
      ]),
    )
    .digest();
}

export function signDiscussion(
  key: string,
  source: Source,
  id: string,
  parent: string,
  body: string,
) {
  const target = Buffer.from(JSON.stringify([id, parent])).toString(
    "base64url",
  );
  return `<!-- work-system-discussion:${target}:${signature(key, source, target, body).toString("hex")} -->\n${body}`;
}

export function readDiscussionReceipt(
  key: string,
  source: Source,
  raw: string,
) {
  const match = header.exec(raw);
  if (!match?.[1] || !match[2]) return;
  const body = raw.slice(match[0].length);
  if (
    !timingSafeEqual(
      signature(key, source, match[1], body),
      Buffer.from(match[2], "hex"),
    )
  )
    return;
  // Only our signer can supply the serialized address at this point.
  const [id, parent] = address.parse(
    JSON.parse(Buffer.from(match[1], "base64url").toString()),
  );
  return { id, parent, body };
}

// An edit on GitHub changes the body signature. Once bound to the remote ID,
// the receipt header can still be removed from the display of that same post.
export function boundDiscussionBody(raw: string, id: string, parent: string) {
  const prefix = `<!-- work-system-discussion:${Buffer.from(JSON.stringify([id, parent])).toString("base64url")}:`;
  return raw.startsWith(prefix) ? raw.replace(header, "") : raw;
}
