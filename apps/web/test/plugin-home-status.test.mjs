import assert from "node:assert/strict";
import test from "node:test";
import {
  declaredHome,
  installedHome,
  missingHomeWarning,
  opensGlobal,
} from "../src/features/plugins/home-status.ts";

const notes = [{ extension: "notes", name: "Notes", kind: "file" }];
const file = { type: "file", extensions: ["notes"] };
test("a static File screen and an inspected stdio tool list give different review warnings", () => {
  const status = (runOn, globalStatus) =>
    declaredHome({ entrypoints: [file], runOn, globalStatus });
  assert.equal(status(null, undefined), "absent");
  assert.equal(status("server", undefined), "unverified");
  assert.equal(
    missingHomeWarning(status("server", "unverified"), notes),
    undefined,
  );
  assert.equal(
    missingHomeWarning(status("server", "absent"), notes),
    "This plugin has no home screen, so members can't browse all .notes files.",
  );
  assert.equal(missingHomeWarning("absent", []), undefined);
  assert.equal(
    declaredHome({ entrypoints: [{ type: "global" }], runOn: "server" }),
    "present",
  );
});
test("a device's File-only result applies to that installation on that device", () => {
  const device = {
    entrypoints: [{ type: "global" }],
    runOn: "device",
    globalStatus: "present",
  };
  assert.equal(installedHome(device, "installed"), "unverified");
  assert.equal(installedHome(device, "installed", "absent"), "absent");
  assert.equal(installedHome(device, "installed", "present"), "present");
  assert.equal(
    installedHome({ ...device, runOn: "server" }, "installed", "absent"),
    "present",
  );
  assert.equal(installedHome(device, "dev", "absent"), "present");
});
test("a device plugin opens its Global to ask for permission until this device finds no Global", () => {
  // Before this member allows it here, the server knows no device entrypoints (07 3.7, PX-14).
  const crm = { entrypoints: [], runOn: "device", globalStatus: "unverified" };
  assert.equal(opensGlobal(crm, "installed", undefined, true), true);
  assert.equal(opensGlobal(crm, "installed", "unverified", true), true);
  assert.equal(opensGlobal(crm, "installed", "present", true), true);
  // Without a local runtime there is no device to ask, so the details open (PE-09).
  assert.equal(opensGlobal(crm, "installed", undefined, false), false);
  // After the first start finds only File screens, PE-09 opens the details (P-125).
  assert.equal(opensGlobal(crm, "installed", "absent", true), false);
  // A server plugin still needs its Global confirmed before opening it.
  assert.equal(
    opensGlobal({ ...crm, runOn: "server" }, "installed", undefined, true),
    false,
  );
  assert.equal(
    opensGlobal(
      { entrypoints: [file], runOn: null },
      "installed",
      undefined,
      true,
    ),
    false,
  );
});
