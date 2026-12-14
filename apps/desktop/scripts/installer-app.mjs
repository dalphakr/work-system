import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rmdir } from "node:fs/promises";
import { join } from "node:path";

export async function withInstaller(dmg, inspect, appName = "Work System.app") {
  // Keep the mount path short even when the build's TMPDIR is on an external disk.
  const root = await mkdtemp("/private/tmp/ws-dmg-");
  const mount = join(root, "mnt");
  // execFileSync includes captured stderr in the error propagated to the caller.
  const options = { stdio: ["ignore", "ignore", "pipe"] };
  let attached = false;
  let mountCreated = false;
  try {
    await mkdir(mount);
    mountCreated = true;
    execFileSync(
      "/usr/bin/hdiutil",
      ["attach", "-readonly", "-nobrowse", "-mountpoint", mount, dmg],
      options,
    );
    attached = true;
    return await inspect(join(mount, appName));
  } finally {
    if (attached) execFileSync("/usr/bin/hdiutil", ["detach", mount], options);
    if (mountCreated) await rmdir(mount);
    await rmdir(root);
  }
}
