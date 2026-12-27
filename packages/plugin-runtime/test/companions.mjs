import assert from "node:assert/strict";
import test from "node:test";
import { prepare } from "../src/package.ts";

const source = { kind: "file", name: "Image", extension: "cr2" };
const sidecar = {
  kind: "file",
  name: "Metadata",
  extension: "xmp",
  sidecarFor: ["cr2"],
};
function bundle(types) {
  const declared = types.map((type) => type.extension);
  const manifest = {
    name: "editor",
    version: "1",
    extensions: {
      "work-system": {
        fileTypes: types,
        screens: [{ type: "file", extensions: declared, resource: "app.html" }],
      },
    },
  };
  return prepare([
    { path: "plugin.json", bytes: Buffer.from(JSON.stringify(manifest)) },
    { path: "app.html", bytes: Buffer.from("fixture") },
  ]).metadata.fileTypes;
}

test("only a declared passive image and a file-kind XMP can form a pair", () => {
  assert.deepEqual(bundle([source, sidecar])[1].sidecarFor, ["cr2"]);
  assert.equal(bundle([source])[0].sidecarFor, undefined);
  for (const changes of [
    { extension: "js" },
    { extension: "html" },
    { extension: "json" },
    { kind: "folder" },
    { sidecarFor: ["txt"] },
    { sidecarFor: ["cr2", "cr2"] },
    { sidecarFor: [] },
    { sidecarFor: ["cr2", "nef"] },
    { sidecarFor: ["../cr2"] },
    { sidecarFor: ["xmp"] },
  ])
    assert.throws(() => bundle([source, { ...sidecar, ...changes }]));
  assert.throws(() => bundle([sidecar]));
  assert.throws(() => bundle([{ ...source, kind: "folder" }, sidecar]));
});
