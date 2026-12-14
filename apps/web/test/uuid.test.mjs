import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import test from "node:test";
import { createUuid } from "../src/uuid.ts";

test("create version-four identifiers with only the HTTP LAN Web Crypto surface", (t) => {
  t.mock.getter(globalThis, "crypto", () => ({
    getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
  }));
  const values = new Set(Array.from({ length: 256 }, createUuid));
  assert.equal(values.size, 256);
  for (const id of values)
    assert.match(
      id,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
});
