"""Check all resolved npm and crates.io versions against OSV. See osv.md."""

import argparse
import collections
import json
import re
import subprocess
import sys
import time
import tomllib
import urllib.error
import urllib.request
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
DESKTOP = ROOT / "apps/desktop/src-tauri"
OSV = "https://api.osv.dev/v1/querybatch"
VERSION = re.compile(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?")
# These IDs must still be reported. Only --macos may accept them, after
# verifying the locked release graph. The two glib IDs describe the same bug.
INACTIVE = {
    ("glib", "0.18.5", "RUSTSEC-2024-0429"),
    ("glib", "0.18.5", "GHSA-wrw7-89jp-8q8g"),
    ("proc-macro-error", "1.0.4", "RUSTSEC-2024-0370"),
    ("chrono", "0.4.45", "RUSTSEC-2026-0543"),
}


def coordinates():
    # pnpm 12 writes its package manager and workspace in separate documents.
    docs = list(yaml.safe_load_all((ROOT / "pnpm-lock.yaml").read_bytes()))
    if len(docs) != 2:
        raise ValueError("Expected both pnpm 12 lockfile documents")
    packages = set()
    for doc in docs:
        if doc["lockfileVersion"] != "9.0" or not doc["packages"]:
            raise ValueError("Unexpected or empty pnpm lockfile")
        for key, metadata in doc["packages"].items():
            name, _, version = key.rpartition("@")
            resolution = metadata["resolution"]
            if (not re.fullmatch(r"(?:@[\w.-]+/)?[\w.-]+", name)
                    or not VERSION.fullmatch(version)
                    or not resolution.get("integrity") or set(resolution) != {"integrity"}):
                raise ValueError(f"Unsupported npm resolution: {key}")
            packages.add(("npm", name, version))

    cargo = tomllib.loads((DESKTOP / "Cargo.lock").read_text(encoding="utf-8"))
    if cargo["version"] != 4 or len(cargo["package"]) < 2:
        raise ValueError("Unexpected or empty Cargo.lock")
    for crate in cargo["package"]:
        name, version = crate["name"], crate["version"]
        if "source" not in crate and name == "work-system-desktop":
            continue
        if (crate["source"] != "registry+https://github.com/rust-lang/crates.io-index"
                or not VERSION.fullmatch(version) or not crate["checksum"]):
            raise ValueError(f"Unsupported Cargo resolution: {name}")
        packages.add(("crates.io", name, version))
    return sorted(packages)


def request(queries):
    body = json.dumps({"queries": queries}).encode()
    req = urllib.request.Request(OSV, body, {"Content-Type": "application/json"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=45) as response:
                return json.load(response)
        except (urllib.error.URLError, TimeoutError) as error:
            if isinstance(error, urllib.error.HTTPError) and error.code not in (
                429, 500, 502, 503, 504
            ):
                raise
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def check_batch(batch):
    pending = {coord: None for coord in batch}
    findings = {coord: set() for coord in batch}
    seen = set()
    while pending:
        queries = []
        for (ecosystem, name, version), token in pending.items():
            query = {"package": {"ecosystem": ecosystem, "name": name}, "version": version}
            if token:
                query["page_token"] = token
            queries.append(query)
        data = request(queries)
        if set(data) != {"results"} or not isinstance(data["results"], list):
            raise ValueError("Unexpected OSV response")
        pages = {}
        for coord, result in zip(pending, data["results"], strict=True):
            if (not isinstance(result, dict) or set(result) - {"vulns", "next_page_token"}
                    or not isinstance(result.get("vulns", []), list)):
                raise ValueError(f"Unexpected OSV result for {coord}")
            for vuln in result.get("vulns", []):
                advisory = vuln["id"]
                if not re.fullmatch(r"[A-Za-z0-9._-]+", advisory):
                    raise ValueError(f"Invalid OSV id for {coord}")
                findings[coord].add(advisory)
            if "next_page_token" in result:
                token = result["next_page_token"]
                if not isinstance(token, str) or not token or (coord, token) in seen:
                    raise ValueError(f"Invalid OSV page token for {coord}")
                seen.add((coord, token))
                pages[coord] = token
        pending = pages
    return findings


def macos_graph():
    output = subprocess.check_output([
        "cargo", "tree", "--locked", "--target", "aarch64-apple-darwin",
        "--edges", "normal,build", "--prefix", "none", "--format", "{p}",
    ], cwd=DESKTOP, text=True)
    names = set()
    for line in output.splitlines():
        name, version, *_ = line.split()
        if not version.startswith("v") or not VERSION.fullmatch(version[1:]):
            raise ValueError("Unrecognized cargo tree output")
        names.add(name)
    if not {"work-system-desktop", "tauri", "serde_json"} <= names:
        raise ValueError("Incomplete desktop dependency graph")
    return names


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--macos", action="store_true",
                        help="accept only reviewed findings absent from macOS arm64 cargo tree")
    parser.add_argument("--json", type=Path, help="write every coordinate and its advisory IDs")
    args = parser.parse_args()
    packages = coordinates()
    findings = {}
    for start in range(0, len(packages), 300):
        findings.update(check_batch(packages[start:start + 300]))
    active = macos_graph() if args.macos else set()
    counts = collections.Counter()
    blocked = reviewed = 0
    report = []
    for (ecosystem, name, version), ids in findings.items():
        counts[ecosystem] += 1
        entry = {"ecosystem": ecosystem, "name": name, "version": version,
                 "blocking": [], "inactive": []}
        for advisory in sorted(ids):
            inactive = (args.macos and ecosystem == "crates.io" and name not in active
                        and (name, version, advisory) in INACTIVE)
            if inactive:
                reviewed += 1
                status = "inactive"
            else:
                blocked += 1
                status = "blocking"
            entry[status].append(advisory)
            print(f"{status} {ecosystem} {name}@{version} https://osv.dev/vulnerability/{advisory}")
        report.append(entry)
    if args.json:
        args.json.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(f"OSV: {dict(counts)}, {blocked} blocking IDs, {reviewed} inactive IDs")
    return int(blocked > 0)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, TypeError, AttributeError, yaml.YAMLError,
            subprocess.CalledProcessError) as error:
        sys.exit(f"OSV check incomplete: {error}")
