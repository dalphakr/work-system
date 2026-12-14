import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";

const refusal =
  "This data folder belongs to the installed server. Start it from its release.";

function real(path: string) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/**
 * Whether dataDir is a data folder of the installed server (Server/db/<name>,
 * with service.py and releases next to db), and if so the release
 * (Server/releases/<sha>) that codePath is inside, or null when it is outside.
 */
function placement(dataDir: string, codePath: string) {
  const databases = existsSync(dataDir)
    ? dirname(real(dataDir))
    : real(dirname(dataDir));
  const server = dirname(databases);
  const releases = join(server, "releases");
  if (
    basename(databases) !== "db" ||
    !existsSync(join(server, "service.py")) ||
    !existsSync(releases)
  )
    return { installed: false } as const;
  const [release, ...inside] = relative(real(releases), real(codePath)).split(
    sep,
  );
  return {
    installed: true,
    release:
      release && /^[0-9a-f]{40,64}$/.test(release) && inside.length
        ? release
        : null,
  } as const;
}

/**
 * An installed data folder opens only from code inside one of its releases.
 * Starting a checkout on it would sync that checkout's schema into the
 * installed database. Returns the refusal, or null when the start is allowed.
 */
export function installedReleaseRefusal(dataDir: string, codePath: string) {
  const where = placement(dataDir, codePath);
  return where.installed && !where.release ? refusal : null;
}

/** The release that opens an installed data folder, or undefined for any other folder. */
export function installedRelease(dataDir: string, codePath: string) {
  const where = placement(dataDir, codePath);
  return where.installed ? (where.release ?? undefined) : undefined;
}
