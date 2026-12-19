import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  applicationSignature,
  checkApplication,
  developerIdSigner,
  satisfies,
} from "../native/updates/macos-signature.mjs";
import {
  digest,
  integratedProduct,
  integratedUpdateFile,
  product,
  signedRelease,
} from "../native/updates/manifest.mjs";
import { withInstaller } from "./installer-app.mjs";

const args = process.argv.slice(2);
const integrated = args[0] === "--integrated";
if (integrated) args.shift();
const expectedProduct = integrated ? integratedProduct : product;
const name = integrated ? "Work System Server.app" : "Work System.app";
const teamOption = args.indexOf("--developer-id-team");
const teamSigner =
  teamOption < 0 ? undefined : developerIdSigner(args.splice(teamOption, 2)[1]);
const [directory, dmg, previousDmg] = args;
const key = await readFile(new URL("../release/public.pem", import.meta.url));
const envelope = JSON.parse(
  await readFile(
    join(directory, integrated ? integratedUpdateFile : "update.json"),
    "utf8",
  ),
);
const metadata = JSON.parse(
  await readFile(
    join(
      directory,
      integrated ? "integrated-release.json" : "desktop-release.json",
    ),
    "utf8",
  ),
);
const signed = signedRelease(envelope, key, expectedProduct);
if (
  metadata.build !== signed.build ||
  metadata.version !== signed.version ||
  (await stat(dmg)).size !== signed.size ||
  (await digest(dmg)) !== signed.sha256
)
  throw Error("Installer does not match its signed release");
let previous =
  previousDmg &&
  (await withInstaller(
    previousDmg,
    (app) => ({
      ...applicationSignature(app, {
        previousInstaller: true,
        expectedProduct,
      }),
      developerId: teamSigner !== undefined && satisfies(app, teamSigner),
    }),
    name,
  ));
if (teamSigner !== undefined) {
  // One-time move to Developer ID: the team replaces the previous release's signer.
  // Installed apps cannot follow this change, so it is published for manual install.
  if (previous?.developerId)
    throw Error("The published release already uses this Developer ID team");
  previous = {
    requirement: `identifier "${expectedProduct}" and ${teamSigner}`,
    credentialHash: null,
  };
}
await withInstaller(
  dmg,
  (app) => checkApplication(app, previous, expectedProduct),
  name,
);
console.log(
  JSON.stringify({
    version: signed.version,
    build: signed.build,
    sha256: signed.sha256,
  }),
);
