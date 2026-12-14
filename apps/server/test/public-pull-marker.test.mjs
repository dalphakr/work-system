import assert from "node:assert/strict";
import test from "node:test";
import {
  publicPullBody,
  publicPullMarker,
  readPublicPullMarker,
} from "../src/modules/projects/public-pull-marker.ts";

const key = "fixture-key";
const who = {
  projectId: "project",
  issueId: "issue",
  githubId: "github-user",
  memberId: "member",
};
const id = "30c8a952-ea1d-4ad4-bbb4-0a41628ecbd1";
const beforeChannelOption = `\n\n<!-- work-system-open:${id}:cec4a1176d632cae7c73248e3d4edc3430b4b8948c2785bd6710ddaf69f4ff76 -->`;

test("existing signed PRs recover as ordinary Issue replies", () => {
  assert.equal(publicPullMarker(key, who, id), beforeChannelOption);
  assert.equal(publicPullMarker(key, who, id, false), beforeChannelOption);
  assert.deepEqual(readPublicPullMarker(beforeChannelOption, key, who), {
    id,
    sendToChannel: false,
    fileReceipt: undefined,
  });
  assert.equal(publicPullBody("Draft" + beforeChannelOption, id), "Draft");
});

test("channel publication is bound to the original request and its identity", () => {
  const marker = publicPullMarker(key, who, id, true);
  const body = "Draft\n" + marker;
  assert.deepEqual(readPublicPullMarker(body, key, who), {
    id,
    sendToChannel: true,
    fileReceipt: undefined,
  });
  assert.equal(publicPullBody(body, id), "Draft\n");
  for (const field of Object.keys(who)) {
    assert.equal(readPublicPullMarker(body, key, { ...who, [field]: "other" }), undefined);
  }
  assert.equal(readPublicPullMarker(marker.replace("channel:", ""), key, who), undefined);
  assert.equal(readPublicPullMarker(beforeChannelOption.replace(id + ":", id + ":channel:"), key, who), undefined);
});
