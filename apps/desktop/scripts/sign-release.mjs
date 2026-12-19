import { execFileSync } from "node:child_process";
import { createPublicKey, sign } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { checkApplication } from "../native/updates/macos-signature.mjs";
import {
  digest,
  integratedInstaller,
  integratedProduct,
  integratedUpdateFile,
  product,
  signedRelease,
  validRelease,
} from "../native/updates/manifest.mjs";
import { withInstaller } from "./installer-app.mjs";

const args = process.argv.slice(2);
const integrated = args[0] === "--integrated";
if (integrated) args.shift();
const expectedProduct = integrated ? integratedProduct : product;
const [dmg, output] = args.map((p) => resolve(p));
if (!output) throw Error("Usage: sign-release.mjs INSTALLER.dmg OUTPUT");
await withInstaller(
  dmg,
  async (app) => {
    checkApplication(app, undefined, expectedProduct);
    const metadata = JSON.parse(
      await readFile(
        join(app, "Contents/Resources/runtime/release.json"),
        "utf8",
      ),
    );
    const plist = join(app, "Contents/Info.plist");
    const field = (name) =>
      execFileSync(
        "/usr/bin/plutil",
        ["-extract", name, "raw", "-o", "-", plist],
        { encoding: "utf8" },
      ).trim();
    if (
      !validRelease(metadata) ||
      field("CFBundleIdentifier") !== expectedProduct ||
      field("CFBundleShortVersionString") !== metadata.version ||
      field("CFBundleURLTypes.0.CFBundleURLSchemes.0") !== "worksystem"
    )
      throw Error("Installer version, bundle identity or URL scheme mismatch");
    const keyFile = join(
      homedir(),
      "Library/Application Support/Work System Release Signing/ed25519.pem",
    );
    if ((await stat(keyFile)).mode & 0o077)
      throw Error("Release key must be readable only by its owner");
    const key = await readFile(keyFile);
    const published = await readFile(
      new URL("../release/public.pem", import.meta.url),
      "utf8",
    );
    if (
      createPublicKey(key).export({ type: "spki", format: "pem" }) !==
        published ||
      (await readFile(
        join(app, "Contents/Resources/runtime/updates/public.pem"),
        "utf8",
      )) !== published
    )
      throw Error("Release key mismatch");
    const { version, build } = metadata;
    const data = Buffer.from(
      JSON.stringify({
        product: expectedProduct,
        ...(integrated && { installer: integratedInstaller }),
        target: "darwin-arm64",
        version,
        build,
        sha256: await digest(dmg),
        size: (await stat(dmg)).size,
      }),
    );
    const envelope = {
      payload: data.toString("base64"),
      signature: sign(null, data, key).toString("base64"),
    };
    signedRelease(envelope, published, expectedProduct);
    await mkdir(output, { recursive: true });
    await writeFile(
      join(output, integrated ? integratedUpdateFile : "update.json"),
      JSON.stringify(envelope) + "\n",
    );
    await writeFile(
      join(
        output,
        integrated ? "integrated-release.json" : "desktop-release.json",
      ),
      JSON.stringify({ version, build }) + "\n",
    );
    console.log(`Signed Work System ${version} (${build})`);
  },
  integrated ? "Work System Server.app" : "Work System.app",
);
