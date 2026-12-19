import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { copyEmbeddedPostgres } from "../../apps/desktop/scripts/postgres-native.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const source = dirname(
  await realpath(join(root, "packages/db/node_modules/embedded-postgres")),
);
const name = "@embedded-postgres/darwin-arm64";
const dir = await mkdtemp(join(tmpdir(), "native-inventory-"));
try {
  console.log(await copyEmbeddedPostgres(join(source, name), join(dir, name)));
  const notices = join(dir, name, "native/notices/provenance.json");
  if (
    !(await readFile(notices)).equals(
      await readFile(join(root, "ops/native/provenance.json")),
    )
  )
    throw Error("Postgres notice mismatch");
} finally {
  await rm(dir, { recursive: true, force: true });
}
