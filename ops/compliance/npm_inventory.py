#!/usr/bin/env python3
"""Utilities for the hash-pinned pnpm archive inventory. No lifecycle scripts run. """
import base64
import hashlib
import http.client
import re
import sys
import tempfile
import time
import urllib.parse
from collections import Counter, deque
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
REGISTRY = "https://registry.npmjs.org"
RAW = "https://raw.githubusercontent.com/"



def require(condition, message):
    if not condition:
        raise ValueError(message)


def key_of(row):
    return row["name"] + "@" + row["version"]


def registry_url(name, version):
    require(re.fullmatch(r"(@[A-Za-z0-9_.-]+/)?[A-Za-z0-9_][A-Za-z0-9_.-]*", name)
            and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+[A-Za-z0-9.+-]*", version),
            f"Unsupported registry package {name}@{version}")
    return f"{REGISTRY}/{name}/-/{name.split('/')[-1]}-{version}.tgz"


def scopes(lock):
    # Order paths by precedence. An optional edge on a production path
    # remains optional. An optional-only platform build is also optional.
    pending = deque()
    rank = {}
    edges = (("dependencies", 0), ("optionalDependencies", 1), ("devDependencies", 2))

    def enqueue(node, parent, importer=False):
        for field, kind in edges:
            for name, ref in node.get(field, {}).items():
                if importer:
                    ref = ref["version"]
                if ref.startswith("link:"):
                    continue  # Each workspace already contributes its own roots.
                target = name + "@" + ref
                if target not in lock["snapshots"]:
                    target = ref  # pnpm alias
                require(target in lock["snapshots"], f"Missing snapshot for {name}: {ref}")
                pending.append((target, 3 if kind == 1 and parent >= 2 else max(parent, kind)))

    for importer in lock["importers"].values():
        enqueue(importer, 0, True)
    result = {}
    while pending:
        target, priority = pending.popleft()
        if rank.get(target, 4) <= priority:
            continue
        rank[target] = priority
        key = target.partition("(")[0]  # peer and patch qualifiers
        result[key] = min(priority, result.get(key, 4))
        enqueue(lock["snapshots"][target], priority)
    missing = set(lock["packages"]) ^ result.keys()
    require(not missing, f"Unresolved lock packages: {sorted(missing)}")
    return {k: ("runtime", "optional", "development", "optional")[v] for k, v in result.items()}


def read_lock(path):
    docs = list(yaml.safe_load_all(path.read_text(encoding="utf-8")))
    # pnpm 12 prepends a separate bootstrap lock for the package manager.
    if len(docs) == 2:
        first = docs.pop(0)
        root = first["importers"]["."]
        require(set(first["importers"]) == {"."} and "packageManagerDependencies" in root
                and set(root) <= {"packageManagerDependencies", "configDependencies"}
                and not root.get("configDependencies")
                and all(k.startswith(("pnpm@", "@pnpm/exe.")) for k in first["packages"]),
                "Unexpected bootstrap document")
        print(f"Separate pnpm bootstrap packages: {len(first['packages'])}", file=sys.stderr)
    require(len(docs) == 1 and docs[0]["lockfileVersion"] == "9.0", "Expected pnpm v9")
    lock = docs[0]
    scope = scopes(lock)
    packages = {}
    for key in sorted(lock["packages"], key=lambda k: k.rsplit("@", 1)):
        name, version = key.rsplit("@", 1)
        resolution = lock["packages"][key]["resolution"]
        source = registry_url(name, version)
        require(set(resolution) <= {"integrity", "tarball"}
                and resolution.get("tarball", source) == source, f"Review source of {key}")
        sri = resolution["integrity"]
        require(sri.startswith("sha512-") and len(base64.b64decode(sri[7:], validate=True)) == 64,
                f"Missing SHA-512 SRI for {key}")
        packages[key] = (source, sri, scope[key])
    return packages, set(lock.get("patchedDependencies", {}))


def digest(path, algorithm):
    result = hashlib.new(algorithm)
    with path.open("rb") as data:
        for part in iter(lambda: data.read(256 * 1024), b""):
            result.update(part)
    return result.hexdigest()


def sha256(data):
    return hashlib.sha256(data).hexdigest()


class Cache:
    """Reuse only digest-verified content. Never send local registry credentials."""

    def __init__(self, path, offline):
        self.path = path
        self.path.mkdir(parents=True, exist_ok=True)
        self.offline = offline
        self.host = None
        self.conn = None
        self.counts = Counter()

    def fetch(self, url, expected, tarball=False):
        algorithm = "sha512" if tarball else "sha256"
        target = self.path / (expected + (".tgz" if tarball else ".source"))
        if target.exists():
            require(digest(target, algorithm) == expected, f"Corrupt cache entry: {target}")
            self.counts["cache"] += 1
            return target
        if tarball:
            npm = Path.home() / ".npm/_cacache/content-v2/sha512"
            local = npm / expected[:2] / expected[2:4] / expected[4:]
            if local.is_file() and digest(local, algorithm) == expected:
                self.counts["npm"] += 1
                return local
        require(not self.offline, f"Not cached: {url}")
        parts = urllib.parse.urlsplit(url)
        require(parts.scheme == "https" and parts.netloc in {
            "registry.npmjs.org", "raw.githubusercontent.com", "codeload.github.com"
        }, f"Unexpected URL: {url}")
        for attempt in range(3):
            try:
                if self.host != parts.netloc or not self.conn:
                    if self.conn:
                        self.conn.close()
                    self.host = parts.netloc
                    self.conn = http.client.HTTPSConnection(self.host, timeout=60)
                self.conn.request("GET", parts.path)
                response = self.conn.getresponse()
                if response.status != 200:
                    raise OSError(f"HTTP {response.status}: {url}")
                with tempfile.NamedTemporaryFile(dir=self.path, delete=False) as out:
                    tmp = Path(out.name)
                    try:
                        with out:
                            for chunk in iter(lambda: response.read(256 * 1024), b""):
                                out.write(chunk)
                                require(out.tell() <= 256 * 1024 * 1024, f"Oversized: {url}")
                        require(digest(tmp, algorithm) == expected, f"Digest mismatch: {url}")
                        tmp.replace(target)
                    finally:
                        tmp.unlink(missing_ok=True)
                self.counts["download"] += 1
                return target
            except (http.client.HTTPException, OSError):
                self.conn.close()
                if attempt == 2:
                    raise
                time.sleep(attempt + 1)
