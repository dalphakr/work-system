import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { attachmentChunkBytes } from "@work-system/protocol/conversations";
import { context } from "../../context.ts";
import { requests } from "../account/request.ts";
import { mediaResponse } from "./media.ts";

export async function exerciseAttachmentMedia({
  db,
  reg,
  call,
  owner,
  member,
  channelId,
  pluginId,
}) {
  const attachmentId = randomUUID();
  const uri = `attachment://${attachmentId}`;
  const bytes = randomBytes(2 * attachmentChunkBytes + 17);
  for (let offset = 0; offset < bytes.length; offset += attachmentChunkBytes) {
    await call(owner, "attachment.upload", {
      id: attachmentId,
      name: "multi-part.mp4",
      size: bytes.length,
      offset,
      data: bytes
        .subarray(offset, offset + attachmentChunkBytes)
        .toString("base64"),
    });
  }
  const post = await call(owner, "thread.create", {
    channelId,
    body: `[Clip](${uri})`,
  });
  const origin = "http://fixture.test";
  const command = (name, input) =>
    requests.run({ sessionId: "session-a", origin }, () =>
      call(member, name, input),
    );
  const open = async (entrypoint) => {
    const { viewId } = await command("plugin.open", {
      pluginId,
      entrypoint,
      attachmentId,
    });
    const { url } = await command("plugin.mediaUrl", { viewId, uri });
    return { viewId, url };
  };
  const read = (url, range, sessionId = "session-a") =>
    requests.run({ sessionId, origin }, () =>
      db.transaction((tx) =>
        mediaResponse(
          db,
          reg,
          context(tx, member),
          new URL(url).pathname.split("/").at(-1),
          new Request(url, { headers: { range } }),
        ),
      ),
    );
  const file = await open("file");
  const preview = await open("preview");
  const start = attachmentChunkBytes - 3;
  const end = start + 7;
  const partial = await read(preview.url, `bytes=${start}-${end}`);
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("content-type"), "video/mp4");
  assert.equal(
    partial.headers.get("content-range"),
    `bytes ${start}-${end}/${bytes.length}`,
  );
  assert.equal(partial.headers.get("content-length"), "8");
  assert.deepEqual(
    Buffer.from(await partial.arrayBuffer()),
    bytes.subarray(start, end + 1),
  );
  await assert.rejects(read(preview.url, "bytes=0-0", "session-b"), {
    code: "forbidden",
  });

  const begin = async (url) => {
    const reader = (await read(url, "bytes=0-")).body.getReader();
    assert.deepEqual(
      Buffer.from((await reader.read()).value),
      bytes.subarray(0, attachmentChunkBytes),
    );
    return reader;
  };
  const inPreview = await begin(preview.url);
  await command("plugin.closeView", { viewId: preview.viewId });
  await assert.rejects(inPreview.read(), { code: "forbidden" });
  await assert.rejects(read(preview.url, "bytes=4-7"), { code: "forbidden" });
  await assert.rejects(
    command("plugin.mediaUrl", { viewId: preview.viewId, uri }),
    { code: "forbidden" },
  );

  const inFile = await begin(file.url);
  await call(owner, "thread.update", {
    threadId: post.id,
    body: "Clip removed",
  });
  await assert.rejects(inFile.read(), { code: "not_found" });
  await assert.rejects(read(file.url, "bytes=4-7"), { code: "not_found" });
  await assert.rejects(
    command("plugin.mediaUrl", { viewId: file.viewId, uri }),
    { code: "not_found" },
  );
}
