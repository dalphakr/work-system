import assert from "node:assert/strict";
import test from "node:test";
import { checkSandboxAvailability } from "@work-system/plugin-runtime";

const validDigest = `ghcr.io/example/plugin-runtime@sha256:${"a".repeat(64)}`;

test("checkSandboxAvailability allows macOS sandbox-exec when OCI image is not set", async () => {
  const result = await checkSandboxAvailability({
    platform: "darwin",
    env: {},
    isExecutable: async (path) => path === "/usr/bin/sandbox-exec",
  });
  assert.deepEqual(result, { available: true, mode: "macos-sandbox" });
});

test("checkSandboxAvailability rejects Linux standalone container without OCI runtime", async () => {
  const result = await checkSandboxAvailability({
    platform: "linux",
    env: {},
    isExecutable: async () => false,
  });
  assert.equal(result.available, false);
  assert.match(result.reason, /isolated plugin runtime/i);
  assert.match(result.reason, /each member's computer/i);
});

test("checkSandboxAvailability rejects when OCI binary is missing or not executable", async () => {
  const result = await checkSandboxAvailability({
    platform: "linux",
    env: {
      WORK_SYSTEM_PLUGIN_OCI: "/usr/bin/docker",
      WORK_SYSTEM_PLUGIN_IMAGE: validDigest,
      WORK_SYSTEM_PLUGIN_OCI_NETWORK: "ws-plugin-isolated",
    },
    isExecutable: async () => false,
  });
  assert.equal(result.available, false);
  assert.match(result.reason, /OCI plugin runtime/i);
});

test("checkSandboxAvailability rejects when OCI image lacks a pinned sha256 digest", async () => {
  const result = await checkSandboxAvailability({
    platform: "linux",
    env: {
      WORK_SYSTEM_PLUGIN_OCI: "/usr/bin/docker",
      WORK_SYSTEM_PLUGIN_IMAGE: "ghcr.io/example/plugin-runtime:latest",
      WORK_SYSTEM_PLUGIN_OCI_NETWORK: "ws-plugin-isolated",
    },
    isExecutable: async (path) => path === "/usr/bin/docker",
  });
  assert.equal(result.available, false);
  assert.match(result.reason, /digest/i);
});

test("checkSandboxAvailability rejects Linux OCI when blocked network is not configured", async () => {
  const result = await checkSandboxAvailability({
    platform: "linux",
    env: {
      WORK_SYSTEM_PLUGIN_OCI: "/usr/bin/docker",
      WORK_SYSTEM_PLUGIN_IMAGE: validDigest,
    },
    blockLocalNetwork: true,
    isExecutable: async (path) => path === "/usr/bin/docker",
  });
  assert.equal(result.available, false);
  assert.match(result.reason, /network/i);
});

test("checkSandboxAvailability allows OCI when runtime, digest image, and blocked network are valid", async () => {
  const result = await checkSandboxAvailability({
    platform: "linux",
    env: {
      WORK_SYSTEM_PLUGIN_OCI: "/usr/bin/docker",
      WORK_SYSTEM_PLUGIN_IMAGE: validDigest,
      WORK_SYSTEM_PLUGIN_OCI_NETWORK: "ws-plugin-isolated",
    },
    blockLocalNetwork: true,
    isExecutable: async (path) => path === "/usr/bin/docker",
  });
  assert.deepEqual(result, { available: true, mode: "oci" });
});

test("checkSandboxAvailability uses OCI checks on macOS when WORK_SYSTEM_PLUGIN_IMAGE is explicitly set", async () => {
  const result = await checkSandboxAvailability({
    platform: "darwin",
    env: {
      WORK_SYSTEM_PLUGIN_IMAGE: validDigest,
    },
    isExecutable: async (path) => path === "/usr/bin/sandbox-exec",
  });
  assert.equal(result.available, false);
  assert.match(result.reason, /OCI plugin runtime/i);
});
