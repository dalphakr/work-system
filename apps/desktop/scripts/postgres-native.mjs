import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pins from "../../../ops/native/provenance.json" with { type: "json" };

const notices = fileURLToPath(new URL("../../../ops/native/", import.meta.url));
const recipe = fileURLToPath(
  new URL("./build-postgres-native.sh", import.meta.url),
);
const env = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C" };
const excluded = /^lib(?:iconv|uuid)(?:\.|$)/i;
const replacements = [
  [pins.openssl, "libcrypto.3.dylib", "libcrypto.dylib"],
  [pins.openssl, "libssl.3.dylib", "libssl.dylib"],
  [pins.libxml2, "libxml2.16.dylib", "libxml2.dylib"],
];
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const tool = (name, ...args) =>
  execFileSync("/usr/bin/" + name, args, {
    env,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });

function sourceName(source) {
  return basename(source.url).split(".tar.")[0];
}

async function build(work) {
  const local = process.env.WORK_SYSTEM_NATIVE_SOURCES;
  const options = {
    cwd: work,
    stdio: "inherit",
    env: { ...env, HOME: work, TMPDIR: work },
  };
  for (const source of [pins.openssl, pins.libxml2]) {
    const archive = join(work, basename(source.url));
    if (local) await copyFile(join(local, basename(archive)), archive);
    else
      execFileSync(
        "/usr/bin/curl",
        [
          "--disable",
          "--fail",
          "--silent",
          "--show-error",
          "--location",
          "--proto",
          "=https",
          "--proto-redir",
          "=https",
          "--retry",
          "2",
          "--max-time",
          "300",
          "--output",
          archive,
          source.url,
        ],
        options,
      );
    assert.equal(
      sha256(await readFile(archive)),
      source.sha256,
      "Native archive SHA-256 mismatch: " + basename(archive),
    );
    execFileSync("/usr/bin/tar", ["-xf", archive], options);
  }
  execFileSync(
    "/bin/sh",
    [
      recipe,
      sourceName(pins.openssl),
      sourceName(pins.libxml2),
      pins.preferredSdk,
    ],
    options,
  );
}

function keepLink({ source, target }) {
  return !excluded.test(basename(source)) && !excluded.test(basename(target));
}

// Own the copy step. Never patch in place, including when the input is a
// symlink into pnpm's store or the destination already exists.
export async function copyEmbeddedPostgres(source, destination) {
  const input = await realpath(source);
  await checkPackage(input);
  await mkdir(dirname(destination), { recursive: true });
  await mkdir(destination);
  const native = join(destination, "native");
  const work = await mkdtemp(join(tmpdir(), "ws-postgres-"));
  try {
    // Node 22.24 also rejects a pre-existing destination directory with
    // errorOnExist. Reserve the root, then copy each child exclusively.
    for (const entry of await readdir(input)) {
      await cp(join(input, entry), join(destination, entry), {
        recursive: true,
        force: false,
        errorOnExist: true,
        async filter(path) {
          const key = relative(input, path);
          if (
            key === "native/pg-symlinks.json" ||
            excluded.test(basename(path)) ||
            replacements.some(
              ([, id, alias]) =>
                key === "native/lib/" + id || key === "native/lib/" + alias,
            )
          )
            return false;
          assert(
            !(await lstat(path)).isSymbolicLink(),
            "Unexpected Postgres symlink: " + key,
          );
          return true;
        },
      });
    }
    const links = await json(join(input, "native/pg-symlinks.json"));
    await writeFile(
      join(native, "pg-symlinks.json"),
      JSON.stringify(links.filter(keepLink)),
      { flag: "wx" },
    );
    await build(work);
    const code = {};
    for (const [source, id, alias] of replacements) {
      const file = join(work, sourceName(source), id);
      code[id] = await codeHash(file);
      for (const name of [id, alias])
        await copyFile(
          file,
          join(native, "lib", name),
          constants.COPYFILE_EXCL,
        );
    }
    await cp(notices, join(native, "notices"), {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
    await writeFile(
      join(native, "build.json"),
      JSON.stringify(
        { code, compiler: tool("clang", "--version").split("\n")[0] },
        null,
        2,
      ) + "\n",
      { flag: "wx" },
    );
    return await verifyPostgresNative(native);
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function checkPackage(folder) {
  const pkg = await json(join(folder, "package.json"));
  assert.equal(pkg.name, pins.package);
  assert.equal(pkg.version, pins.packageVersion);
}

// The code section survives Developer ID signing. A file hash would change.
async function codeHash(file) {
  assert.equal(tool("lipo", "-archs", file).trim(), "arm64");
  const load = tool("otool", "-l", file);
  assert.match(
    load,
    /cmd LC_BUILD_VERSION\s+cmdsize \d+\s+platform 1\s+minos 15\.0\s+sdk (?:1[5-9]|[2-9][0-9])\.\d+\b/,
  );
  assert.doesNotMatch(load, /cmd LC_RPATH\b/);
  const text = load.match(
    /sectname __text\s+segname __TEXT\s+addr \S+\s+size (0x\w+)\s+offset (\d+)/,
  );
  assert(text, "Missing Mach-O code: " + file);
  const bytes = await readFile(file);
  const code = bytes.subarray(
    Number(text[2]),
    Number(text[2]) + Number(text[1]),
  );
  assert(code.length && code.length === Number(text[1]));
  return sha256(code);
}

function dependencies(file) {
  return [
    ...tool("otool", "-arch", "arm64", "-L", file).matchAll(
      /^\s+(\S+) \(compatibility version /gm,
    ),
  ].map((m) => m[1]);
}

function checkImports(files, lib) {
  const symbols = tool("nm", "-arch", "arm64", "-um", ...files);
  const counts = {};
  for (const [, id] of replacements) {
    const exports = new Set(
      tool("nm", "-arch", "arm64", "-gjU", join(lib, id)).split("\n"),
    );
    const required = new Set();
    const module = id.split(".")[0];
    for (const [, symbol, from] of symbols.matchAll(
      /external (\S+) \(from ([^)]+)\)/g,
    )) {
      if (from.split(".")[0] === module) required.add(symbol);
    }
    assert(required.size, "No imports from " + id);
    for (const symbol of required)
      assert(exports.has(symbol), id + " missing " + symbol);
    counts[id] = required.size;
  }
  return counts;
}

export async function verifyPostgresNative(native) {
  await checkPackage(dirname(native));
  const files = [];
  for (const entry of await readdir(native, {
    recursive: true,
    withFileTypes: true,
  })) {
    assert(
      !entry.isSymbolicLink() && !excluded.test(entry.name),
      "Forbidden native entry: " + entry.name,
    );
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    if (/^(bin|lib)\//.test(relative(native, path))) files.push(path);
  }
  assert(
    (await json(join(native, "pg-symlinks.json"))).every(keepLink),
    "Excluded library in pg-symlinks.json",
  );
  for (const name of await readdir(notices)) {
    assert(
      (await readFile(join(native, "notices", name))).equals(
        await readFile(join(notices, name)),
      ),
      "Stale native notice: " + name,
    );
  }
  const links = tool("otool", "-arch", "all", "-L", ...files);
  for (const [, path] of links.matchAll(
    /^\s+(.+?) \(compatibility version /gm,
  )) {
    if (excluded.test(basename(path))) assert.equal(path, pins.systemIconv);
  }
  assert.doesNotMatch(
    tool("nm", "-arch", "all", "-gm", ...files),
    /\b_libiconv\w*|\(from libuuid\b/,
  );
  const lib = join(native, "lib");
  const uuid = tool(
    "nm",
    "-arch",
    "arm64",
    "-um",
    join(lib, "postgresql/uuid-ossp.dylib"),
  );
  for (const name of ["generate_random", "generate_time", "unparse"])
    assert(uuid.includes("_uuid_" + name + " (from libSystem)"));
  const { code, compiler } = await json(join(native, "build.json"));
  const postgres = dependencies(join(native, "bin/postgres"));
  for (const [, id, alias] of replacements) {
    const installName = "@rpath/" + id;
    assert(
      postgres.includes(installName),
      "Missing Postgres dependency: " + id,
    );
    const expected = [installName, "/usr/lib/libSystem.B.dylib"];
    if (id === "libssl.3.dylib") expected.push("@rpath/libcrypto.3.dylib");
    if (id === "libxml2.16.dylib")
      expected.push(pins.systemIconv, "/usr/lib/libz.1.dylib");
    for (const name of [id, alias]) {
      const path = join(lib, name);
      assert.equal(
        await codeHash(path),
        code[id],
        "Unexpected native code: " + name,
      );
      assert.deepEqual(dependencies(path).sort(), expected.sort());
      if (id === "libxml2.16.dylib") {
        const symbols = tool("nm", "-um", path);
        for (const symbol of ["_iconv_open", "_iconv", "_iconv_close"])
          assert(symbols.includes(symbol + " (from libiconv)"));
        assert.match(tool("strings", path), /^21504$/m);
      }
      if (id === "libcrypto.3.dylib")
        assert(
          tool("strings", path).includes(
            "OpenSSL " + pins.openssl.version + " ",
          ),
        );
    }
  }
  return {
    postgresql: pins.postgresql,
    openssl: pins.openssl.version,
    libxml2: pins.libxml2.version,
    iconv: pins.systemIconv,
    uuid: "libSystem",
    files: files.length,
    imports: checkImports(files, lib),
    compiler,
    code,
  };
}

export async function verifyIntegratedPostgres(app) {
  return verifyPostgresNative(
    join(
      app,
      "Contents/Resources/runtime/server/node_modules",
      pins.package,
      "native",
    ),
  );
}

if (import.meta.main) {
  console.log(
    JSON.stringify(
      await verifyIntegratedPostgres(resolve(process.argv[2])),
      null,
      2,
    ),
  );
}
