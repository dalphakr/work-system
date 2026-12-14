import assert from "node:assert/strict";
import test from "node:test";
import { App } from "@modelcontextprotocol/ext-apps";
import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { fileSession } from "../src/features/plugins/file-session.ts";
import { mediaUrl } from "../src/features/plugins/media.ts";
import { sendScreenInput } from "../src/features/plugins/screen-input.ts";

for (const [name, uri, result] of [
  ["recording.mp3", "attachment://87654321-4321-4321-8321-123456789abc", null],
  ["notes.md", "ws-file://project/notes.md", null],
  [
    "summary",
    "ui://fixture/summary",
    { content: [], _meta: { label: "Saved" } },
  ],
])
  test(
    "MCP Apps initializes " + name + " through the host bridge",
    async (t) => {
      const app = new App(
        { name: "fixture", version: "1" },
        {},
        { autoResize: false },
      );
      const bridge = new AppBridge(
        null,
        { name: "Work System", version: "0.1" },
        { serverResources: {} },
      );
      const [host, guest] = InMemoryTransport.createLinkedPair();
      t.after(async () => {
        await app.close();
        await bridge.close();
      });
      const seen = [];
      const args = { file: { name, resourceUri: uri, writable: false } };
      app.ontoolinput = ({ arguments: input }) => seen.push(["input", input]);
      app.ontoolresult = (reply) => seen.push(["result", reply]);
      const done = Promise.withResolvers();
      bridge.oninitialized = () => {
        void sendScreenInput(
          bridge,
          args,
          result,
          new AbortController().signal,
        ).then(done.resolve, done.reject);
      };
      const files = fileSession(
        "this-view",
        { uri, local: true, writable: false },
        async (command, params) => {
          assert.equal(command, "local.plugin.read");
          assert.deepEqual(params, { viewId: "this-view", uri });
          return {
            contents: [
              { uri, text: "note", _meta: { etag: "v0", editVersion: 0 } },
            ],
          };
        },
      );
      bridge.onreadresource = ({ uri }) => files.read(uri);
      await bridge.connect(host);
      await app.connect(guest);
      await done.promise;
      if (name === "notes.md") {
        const read = await app.readServerResource({ uri });
        assert.deepEqual(read.contents[0]._meta, {
          etag: "v0",
          revision: 0,
          editVersion: 0,
        });
      } else if (name === "recording.mp3") {
        const method = "work-system/resources/mediaUrl";
        const params = z.object({ uri: z.string() }).strict();
        bridge.setRequestHandler(
          z.object({ method: z.literal(method), params }),
          ({ params: request }) =>
            mediaUrl(
              { viewId: "media-grant" },
              request,
              new AbortController().signal,
              async (input) => {
                assert.deepEqual(input, { viewId: "media-grant", uri });
                return {
                  url: "https://fixture.example.test/stream/one",
                  expiresAt: new Date(Date.now() + 30_000).toISOString(),
                };
              },
            ),
        );
        const ticket = await app.request(
          { method, params: { uri } },
          z.object({ url: z.string(), expiresAt: z.string() }),
        );
        assert.equal(ticket.url, "https://fixture.example.test/stream/one");
      }
      assert.deepEqual(
        seen,
        result === null
          ? [["input", args]]
          : [
              ["input", args],
              ["result", result],
            ],
      );
    },
  );
