#!/bin/bash
# Build the macOS Node distribution used by the desktop packaging hook.
set -euo pipefail
if [[ $(uname -sm) != 'Darwin arm64' || $# != 1 ]]; then
  echo 'Usage on Apple Silicon: build-macos-runtime.sh BUILD_DIRECTORY' >&2
  exit 2
fi

version=22.24.0
archive="node-v$version.tar.xz"
checksum=96126a642227a60dc2c2b30d8ded771141da9e126903618e6ce2a6ac6d452102
patch_dir=$(cd "$(dirname "$0")" && pwd -P)
mkdir -p "$1"
build_root=$(cd "$1" && pwd -P)
cd "$build_root"
if [[ ! -e "$archive" ]]; then
  curl --fail --location --retry 2 "https://nodejs.org/dist/v$version/$archive" -o "$archive.part"
  mv "$archive.part" "$archive"
fi
echo "$checksum  $archive" | shasum -a 256 -c -
patch_hash=$(shasum -a 256 "$patch_dir/os-uname-permission.patch" | cut -d' ' -f1)
source_dir="node-v$version"
if [[ ! -e "$source_dir" ]]; then
  staging=$(mktemp -d "$build_root/node-source.XXXXXX")
  trap 'rm -rf "$staging"' EXIT
  tar -xf "$archive" -C "$staging"
  (cd "$staging/$source_dir" && patch -p1 < "$patch_dir/os-uname-permission.patch")
  echo "$patch_hash" > "$staging/$source_dir/.work-system-patch"
  mv "$staging/$source_dir" "$source_dir"
fi
if [[ $(cat "$source_dir/.work-system-patch" 2>/dev/null) != "$patch_hash" ]]; then
  echo 'Choose a separate build directory for these source inputs.' >&2
  exit 1
fi

export MACOSX_DEPLOYMENT_TARGET=15.0
export TMPDIR="$build_root/tmp"
export XDG_CACHE_HOME="$build_root/cache"
export CLANG_MODULE_CACHE_PATH="$XDG_CACHE_HOME/clang"
mkdir -p "$TMPDIR" "$CLANG_MODULE_CACHE_PATH"
cd "$source_dir"
"${PYTHON:-python3}" configure.py --prefix="$build_root/install" --with-intl=full-icu
unset V
make -j"${JOBS:-3}" node
"$patch_dir/check-macos-runtime.sh" "$PWD/out/Release/node"
mkdir -p "$build_root/install/bin"
install -m 755 out/Release/node "$build_root/install/bin/node"
install -m 644 LICENSE "$build_root/install/LICENSE"
"$build_root/install/bin/node" --input-type=module - "$build_root/install" "$version" "$checksum" "$patch_hash" <<'JS'
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
const [, , prefix, version, sourceSHA256, patchSHA256] = process.argv;
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
writeFileSync(join(prefix, 'node-provenance.json'), JSON.stringify({
  version: process.version,
  platform: process.platform,
  arch: process.arch,
  source: `https://nodejs.org/dist/v${version}/node-v${version}.tar.xz`,
  sourceSHA256, patchSHA256,
  binarySHA256: sha(process.execPath), licenseSHA256: sha(join(prefix, 'LICENSE')),
}, null, 2) + '\n');
JS
