import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { messageBody } from "../src/composer-text.ts";
import { failureReason } from "../src/composer-uploads-state.ts";
import {
  type Attempt,
  type Delivery,
  draft,
  enqueue,
  loadDraft,
  outbox,
  saveDraft,
  settle,
} from "../src/drafts.ts";

Object.defineProperty(globalThis, "window", { value: {}, configurable: true });
const {
  deliveryFailure,
  deliveryRows,
  restoreDelivery,
  unconfirmedDiscards,
  watchDeliveryReads,
} = await import("../src/composer-delivery.tsx");
const { UploadStrip } = await import("../src/composer-uploads.tsx");

function message(body: string): Delivery {
  return {
    id: randomUUID(),
    expectedMemberId: randomUUID(),
    expectedWorkspaceId: randomUUID(),
    channelId: randomUUID(),
    parentThreadId: randomUUID(),
    sendToChannel: true,
    visibility: "public",
    body,
  };
}

test("each discarded send keeps its place as another post arrives and a retry fails", () => {
  const place = randomUUID();
  const attachment = { id: randomUUID(), image: false, name: "Plan [2].pdf" };
  const original = messageBody(
    draft.parse({
      body: `[@Rin](member://${randomUUID()}) please check this.`,
      files: [attachment],
    }),
  );
  const first = { request: message(original), error: "Offline." };
  const second = { request: message("Another reply"), error: "Offline." };
  for (const item of [first, second]) {
    enqueue(place, item.request);
    const sending = outbox(place).at(-1);
    assert.ok(sending && settle(place, sending, item));
  }
  const order = outbox(place).map((v) => v.request.id);
  const until = Date.now() + 5000;
  const discarded = [second, first].map((item) => {
    assert.ok(settle(place, item));
    return { item, until };
  });
  const third = message("Newer message");
  enqueue(place, third);
  const following = draft.parse({
    body: "A separate draft.",
    files: [{ ...attachment, id: randomUUID() }],
  });
  saveDraft(place, following);
  const rows = deliveryRows(outbox(place), discarded, order);
  assert.deepEqual(
    rows.map((row) => row.item.request),
    [first.request, second.request, third],
  );
  assert.ok(restoreDelivery(place, { item: first, until }));
  assert.equal(restoreDelivery(place, { item: first, until }), false);
  const retry: Attempt = { request: first.request };
  assert.ok(settle(place, first, retry));
  const failed = { request: retry.request, error: "Connection lost." };
  assert.ok(settle(place, retry, failed));
  assert.equal(settle(place, retry), false);
  const remaining = deliveryRows(
    outbox(place),
    [{ item: second, until }],
    order,
  );
  assert.equal(remaining[0]?.item, failed);
  assert.equal(remaining[0]?.item.request.body, original);
  assert.equal(remaining[0]?.item.request.sendToChannel, true);
  assert.equal(remaining[1]?.until, until);
  assert.equal(
    restoreDelivery(place, { item: second, until: Date.now() }),
    false,
  );
  assert.deepEqual(loadDraft(place), following);
  assert.equal(outbox(place).length, 2);
});

test("only a known connection failure replaces the original reason", () => {
  assert.equal(
    failureReason(
      "Couldn't reach this workspace. Check your connection and try again.",
    ),
    "Can't reach the server.",
  );
  assert.equal(
    failureReason("Delivery wasn’t confirmed."),
    "Delivery wasn’t confirmed.",
  );
  assert.equal(failureReason("Access denied."), "Access denied.");
});

test("the failed tile precedes completed and active files with separate remove targets", () => {
  const file = new File(["0123456789"], "Draft.txt");
  const complete = {
    id: randomUUID(),
    image: true,
    name: "Photo.jpg",
    size: 1024,
  };
  const running = {
    id: randomUUID(),
    file,
    offset: 7,
    ready: false,
    preceding: new Set([complete.id]),
  };
  const failed = {
    ...running,
    id: randomUUID(),
    file: new File(["report"], "Report.pdf"),
    error:
      "Couldn't reach this workspace. Check your connection and try again.",
  };
  const render = (jobs: (typeof running)[]) =>
    renderToStaticMarkup(
      createElement(UploadStrip, {
        files: [complete],
        jobs,
        disabled: false,
        retry: () => assert.fail("Unexpected retry"),
        remove: () => assert.fail("Unexpected removal"),
      }),
    );
  const html = render([running, failed]);
  assert.match(html, /m-upload-pin/);
  assert.ok(html.indexOf("Report.pdf") < html.indexOf("Photo.jpg"));
  assert.match(html, /Try again, Report.pdf/);
  assert.ok(html.includes(`aria-describedby="upload-error-${failed.id}"`));
  assert.ok(html.includes(`id="upload-error-${failed.id}"`));
  assert.ok(
    html.includes(
      '<span class="m-upload-name" dir="auto">Re<span class="m-file-tail">port.pdf</span></span>',
    ),
  );
  assert.match(html, /class="m-upload-tile" aria-label="Report\.pdf"/);
  assert.match(html, /m-upload-reason[^>]*role="alert"/);
  assert.match(html, /<span>Try again<\/span>/);
  assert.match(html, /Remove Report.pdf/);
  assert.match(html, /Remove Photo.jpg/);
  assert.match(html, /Uploaded <\/span>1 KB/);
  assert.match(html, /Uploading… 70%/);
  assert.match(html, /Remove Draft.txt/);
  assert.doesNotMatch(
    render([]),
    /m-upload-pin|Uploading|Report.pdf|Draft.txt/,
  );
});

test("interrupted delivery uses the short connection reason without masking other causes", () => {
  for (const reason of [
    "The connection was interrupted.",
    "Connection interrupted.",
    "Couldn't reach this workspace. Check your connection and try again.",
  ]) {
    assert.equal(
      deliveryFailure(reason),
      "Couldn't send. Can't reach the server.",
    );
  }
  assert.equal(
    deliveryFailure("Delivery wasn’t confirmed."),
    "Couldn't send. Delivery wasn’t confirmed.",
  );
  assert.equal(
    deliveryFailure("Couldn't send. Access denied."),
    "Couldn't send. Access denied.",
  );
});

test("an off-page channel projection retires only its own undo and leaves the following draft alone", () => {
  const cache = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  });
  const place = randomUUID();
  const request = message("Send to both places");
  const second = { ...request, id: randomUUID(), sendToChannel: false };
  const deadline = Date.now() + 5000;
  let removed: { item: Attempt; until: number }[] = [request, second].map(
    (entry) => ({
      item: { request: entry, error: "Delivery wasn’t confirmed." },
      until: deadline,
    }),
  );
  const draftAfter = draft.parse({ body: "예산 확인 중\n다음 답글" });
  saveDraft(place, draftAfter);
  const echo = {
    id: request.id,
    authorId: request.expectedMemberId,
    channelId: request.channelId,
    parentThreadId: request.parentThreadId,
    isPrivate: false,
  };
  const replies = ["chat", c.listReplies.name, request.parentThreadId];
  const channel = ["chat", c.listThreads.name, request.channelId];
  cache.setQueryData(replies, {
    threads: [
      { ...echo, authorId: randomUUID() },
      { ...echo, parentThreadId: randomUUID() },
      { ...echo, channelId: randomUUID() },
      { ...echo, isPrivate: true },
    ],
  });
  let reads = 0;
  const stop = watchDeliveryReads(cache, (data) => {
    reads++;
    removed = unconfirmedDiscards(removed, data);
  });
  try {
    cache.setQueryData(["search", c.listThreads.name], { threads: [echo] });
    assert.equal(reads, 1);
    assert.equal(removed.length, 2);
    cache.setQueryData(channel, {
      pages: [{ threads: [] }, { threads: [echo] }],
    });
    assert.equal(reads, 2);
    assert.deepEqual(
      removed.map((row) => row.item.request.id),
      [second.id],
    );
    assert.equal(removed[0]?.until, deadline);
    assert.deepEqual(loadDraft(place), draftAfter);
    assert.equal(outbox(place).length, 0);
  } finally {
    stop();
    cache.clear();
  }
});
