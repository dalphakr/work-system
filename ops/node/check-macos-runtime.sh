#!/bin/bash
# Test only trusted Node builtins. Plugins still use their regular deny-default profile.
set -euo pipefail
if [[ $(uname -s) != Darwin || $# != 1 ]]; then
  echo 'Usage on macOS: check-macos-runtime.sh PATH_TO_NODE' >&2
  exit 2
fi
ulimit -c 0
"$1" --input-type=module - <<'JS'
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
const [major,minor] = process.versions.node.split('.').map(Number);
assert(major === 22 && minor >= 24, 'Desktop runtime must be a patched Node.js 22.24 or later 22.x release');
const profile = '(version 1)(allow default)(deny sysctl-read (sysctl-name "kern.hostname") (sysctl-name "kern.version"))';
const probe = `
  import assert from 'node:assert/strict';
  import os from 'node:os';
  assert.equal(process.arch, 'arm64');
  assert.equal(os.homedir(), '/plugin-test-home');
  const values = [os.hostname, os.version].map(read => {
    try { return read(); } catch (error) {
      if (!['EPERM', 'EACCES', 'ERR_ACCESS_DENIED'].includes(error.info?.code ?? error.code)) throw error;
      return null;
    }
  });
  process.stdout.write(JSON.stringify(values));
`;
const result = spawnSync('/usr/bin/sandbox-exec',
  ['-p', profile, process.execPath, '--input-type=module', '-e', probe],
  { env: { HOME: '/plugin-test-home' }, encoding: 'utf8' });
if (result.status !== 0) throw Error('The Node sidecar must support node:os when uname is denied. Select a verified WORK_SYSTEM_NODE_PREFIX.');
const [hostname, version] = JSON.parse(result.stdout);
if (hostname === os.hostname() || version === os.version())
  throw Error('The Node sidecar exposed restricted system information.');
JS
