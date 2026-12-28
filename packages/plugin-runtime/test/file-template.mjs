import assert from "node:assert/strict";
import test from "node:test";
import { prepare, validFileTemplate } from "../src/index.ts";

const drawing = "  0\nSECTION\n  2\nENTITIES\n  0\nENDSEC\n  0\nEOF\n";
function document(extension, content, changes = {}) {
  const template = `templates/Blank.${extension}`;
  const type = {
    extension,
    name: "Document",
    kind: "file",
    template,
    preferred: true,
    ...changes,
  };
  const manifest = {
    name: "writing",
    version: "1",
    extensions: {
      "work-system": {
        fileTypes: [type],
        screens: [
          { type: "file", extensions: [extension], resource: "view.html" },
        ],
      },
    },
  };
  return prepare([
    { path: "plugin.json", bytes: Buffer.from(JSON.stringify(manifest)) },
    { path: "view.html", bytes: Buffer.from("<main></main>") },
    ...(content === undefined
      ? []
      : [{ path: template, bytes: Buffer.from(content) }]),
  ]);
}

test("regular templates are optional, static, extension-bound package documents", () => {
  const declared = document("dxf", drawing).metadata.fileTypes[0];
  assert.equal(declared.template, "templates/Blank.dxf");
  assert.equal(declared.preferred, true);
  assert.equal(
    document("js", undefined, { template: null, preferred: undefined }).metadata
      .fileTypes[0].template,
    null,
  );
  for (const value of [
    undefined,
    "",
    "some script",
    drawing.replace("ENTITIES", "OLE2FRAME"),
  ])
    assert.throws(() => document("dxf", value), { code: "invalid_plugin" });
  for (const changes of [
    { required: ["sibling"] },
    { template: "view.html" },
    { template: "templates" },
    { template: "templates/Other.dxf" },
  ])
    assert.throws(() => document("dxf", drawing, changes), {
      code: "invalid_plugin",
    });
  assert.throws(() => document("dxf", drawing, { template: "../Other.dxf" }));
  assert.throws(() => document("dxf", drawing, { preferred: "yes" }));
  for (const suffix of [
    "js",
    "sh",
    "json",
    "toml",
    "docm",
    "xlsm",
    "pptm",
    "html",
    "svg",
    "psd",
    "ai",
    "pdf",
    "docx",
    "pptx",
    "xlsx",
  ])
    assert.throws(() => document(suffix, drawing), { code: "invalid_plugin" });
});

test("PDF-family templates refuse executable actions, attachments and non-PDF artwork", () => {
  for (const extension of ["pdf", "ai"]) {
    const valid = (raw) =>
      validFileTemplate(extension, `Blank.${extension}`, Buffer.from(raw));
    const file =
      "%PDF-1.4\n1 0 obj\n<</Type/Catalog>>\nendobj\nstartxref\n9\n%%EOF\n";
    for (const action of [
      "/JavaScript",
      "/J#53",
      "/Launch",
      "/OpenAction",
      "/EmbeddedFile",
      "/ObjStm",
    ])
      assert.equal(valid(file.replace("/Type", `${action} /Type`)), false);
    assert.equal(valid("%!PS-Adobe-3.0"), false);
    assert.equal(valid(file.slice(0, -8)), false);
  }
});
