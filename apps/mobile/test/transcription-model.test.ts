import assert from "node:assert/strict";
import test from "node:test";
import { transcriptionModel } from "@work-system/protocol/transcriptions";
import { modelDescription, phoneStart } from "../src/transcription-model.ts";

const room = {
  source: "room",
  channelId: "channel",
  isPrivate: false,
} as const;
const workspace = { name: "Workspace default" };

test("phone microphones and imports require the workspace route and never choose a personal model", () => {
  const file = new File(["sample"], "meeting.wav");
  for (const input of [room, { ...room, source: "file", file } as const]) {
    assert.equal(phoneStart(input, undefined), undefined);
    const result = phoneStart(input, workspace);
    assert.deepEqual(result, { ...input, model: { scope: "workspace" } });
    assert.ok(transcriptionModel.safeParse(result?.model).success);
  }
  assert.equal(phoneStart({ ...room, source: "file" }, workspace), undefined);
  assert.equal(phoneStart({ ...room, source: "call" }, workspace), undefined);
});

test("private capture needs explicit confirmation of the current choice on every start", () => {
  const local = { ...room, isPrivate: true };
  const imported = {
    ...local,
    source: "file",
    file: new File([], "meeting.wav"),
  } as const;
  for (const input of [local, imported]) {
    assert.equal(phoneStart(input, workspace), undefined);
    assert.equal(phoneStart(input, workspace, { ...workspace }), undefined);
    assert.equal(phoneStart(input, undefined, workspace), undefined);
    const result = phoneStart(input, workspace, workspace);
    assert.deepEqual(result, {
      ...input,
      model: { scope: "workspace", allowPrivate: true },
    });
    assert.ok(transcriptionModel.safeParse(result?.model).success);
    assert.equal(phoneStart(input, workspace), undefined);
    assert.deepEqual(phoneStart(room, workspace, workspace)?.model, {
      scope: "workspace",
    });
  }
});

test("a paired Mac receives only the request and audience, even without an available phone model", () => {
  for (const isPrivate of [false, true]) {
    const request = { ...room, source: "mac", isPrivate } as const;
    assert.deepEqual(phoneStart(request, undefined), request);
    assert.deepEqual(
      phoneStart(
        { ...request, file: new File([], "old.wav") },
        workspace,
        workspace,
      ),
      request,
    );
  }
});

test("only a configured fallback is mentioned and the model description never repeats the model name", () => {
  const purpose =
    "Gets the text to correct errors, group topics and write first-person replies.";
  assert.equal(modelDescription(workspace), purpose);
  assert.equal(modelDescription({ ...workspace, hasFallback: false }), purpose);
  assert.equal(
    modelDescription({ ...workspace, hasFallback: true }),
    `${purpose} If it isn’t available, another workspace model is used.`,
  );
});
