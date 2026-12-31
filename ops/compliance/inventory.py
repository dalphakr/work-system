"""Generate distribution notices from hash-checked npm and crates.io archives."""
import argparse
import base64
import hashlib
import json
import re
import subprocess
import tarfile
import tomllib
from pathlib import Path

import yaml

from npm_inventory import ROOT, Cache, read_lock, registry_url, require

SUPPORT = Path(__file__).resolve().parent / "attribution"
LICENSE_FILE = re.compile(
    r"^(?:licen[cs]es?|copying|copyright|notices?|third[-_ .]?party|credits|ofl|patents|unlicense|authors)(?:[._ -].*)?$", re.I
)


def text(data):
    result = data.decode("utf-8-sig", "replace")
    return "\n".join(line.rstrip() for line in result.splitlines()).strip()


def read_archive(file, ecosystem):
    documents, info, revision, readme = {}, {}, "", ""
    with tarfile.open(file, "r:gz") as archive:
        for item in archive:
            if not item.isfile() or "/" not in item.name:
                continue
            path = item.name.split("/", 1)[1]
            name = path.split("/")[-1]
            if ecosystem == "npm" and path == "package.json":
                info = json.loads(archive.extractfile(item).read())
            elif ecosystem == "cargo" and path == "Cargo.toml":
                info = tomllib.loads(text(archive.extractfile(item).read()))["package"]
            elif path == ".cargo_vcs_info.json":
                revision = json.loads(archive.extractfile(item).read()).get("git", {}).get("sha1", "")
            elif path.lower() in ("readme", "readme.md"):
                readme = text(archive.extractfile(item).read())
            elif LICENSE_FILE.match(name) and not re.search(
                r"\.(?:[cm]?[jt]sx?|css|map|rs|py|json|html|png|woff2?)$", name, re.I
            ):
                require(item.size < 12_000_000, f"Review large notice {path}")
                doc = text(archive.extractfile(item).read())
                if doc and "\0" not in doc:
                    documents[path] = doc
    return info, documents, revision, readme


def npm_supplement(name, version, readme, packages):
    linked = {
        "@esbuild/": "esbuild",
        "@napi-rs/image-": "@napi-rs/image",
        "@napi-rs/canvas-": "@napi-rs/canvas",
        "@tauri-apps/cli-": "@tauri-apps/cli",
        "@rolldown/": "rolldown",
    }
    for prefix, parent in linked.items():
        if name.startswith(prefix):
            return packages.get((parent, version), {})
    upstream = {
        "@fugood/node-whisper-wasm": "whisper-node",
        "onnxruntime-web": "onnxruntime", "onnxruntime-common": "onnxruntime",
        "@aws-sdk/": "aws-sdk-js-v3", "@biomejs/": "biome",
        "@drizzle-team/brocli": "brocli", "drizzle-orm": "drizzle-orm",
        "@earendil-works/": "pi-mono", "@joshwooding/": "vite-plugin-react-docgen-typescript",
        "@napi-rs/wasm-runtime": "napi-rs", "@oxc-parser/": "oxc", "oxc-resolver": "oxc-resolver",
        "@oxc-resolver/": "oxc-resolver", "embla-carousel": "embla-carousel",
        "@storybook/": "storybook", "storybook": "storybook",
        "react-remove-scroll-bar": "react-remove-scroll-bar", "saxes": "saxes",
        "postgres": "postgres",
    }
    if (name, version) == ("guid-typescript", "1.0.9"):
        # The archive names the author and the ISC license but omits its text.
        source = json.loads((SUPPORT / "sources.json").read_text())["isc.txt"]
        return {"package.json": "Author: nicolas. License: ISC.",
                source: (SUPPORT / "npm" / "isc.txt").read_text()}
    for prefix, project in upstream.items():
        if name.startswith(prefix):
            file = project + ".txt"
            url = json.loads((SUPPORT / "sources.json").read_text())[file]
            return {url: (SUPPORT / "npm" / file).read_text()}
    if name in ("lru_map", "pgpass", "pg-types", "data-uri-to-buffer") and "Permission is hereby granted" in readme:
        return {"README": readme[readme.rfind("Copyright", 0, readme.index("Permission is hereby granted")):]}
    if name == "format" and version == "0.2.2":
        require("MIT license" in readme and "Copyright 2010 - 2014 Sami Samhuri" in readme, "Review format")
        return {"README": "Copyright 2010 - 2014 Sami Samhuri sami@samhuri.net"}
    if name == "drizzle-kit" and version == "0.31.11":
        return {"package.json": "Drizzle Team (package author). The package declares the MIT license."}
    return {}


def graph():
    lock = ROOT / "pnpm-lock.yaml"
    packages, patches = read_lock(lock)
    bootstrap = next(yaml.safe_load_all(lock.read_bytes()))["packages"]
    for key, item in bootstrap.items():
        packages[key] = registry_url(*key.rsplit("@", 1)), item["resolution"]["integrity"], "development"
    for key, (source, sri, scope) in sorted(packages.items()):
        name, version = key.rsplit("@", 1)
        yield "npm", name, version, source, scope, base64.b64decode(sri[7:]).hex(), key in patches
    manifest = ROOT / "apps/desktop/src-tauri/Cargo.toml"
    for entry in tomllib.loads(manifest.with_suffix(".lock").read_text())["package"]:
        if "source" not in entry and entry["name"] == "work-system-desktop":
            continue
        require(entry.get("source") == "registry+https://github.com/rust-lang/crates.io-index", "Unknown crate source")
        name, version = entry["name"], entry["version"]
        url = f"https://static.crates.io/crates/{name}/{name}-{version}.crate"
        yield "cargo", name, version, url, "optional", entry["checksum"], False


def cargo_graph():
    def tree(edges):
        out = subprocess.check_output(["cargo", "tree", "--manifest-path", str(ROOT / "apps/desktop/src-tauri/Cargo.toml"),
            "--target", "aarch64-apple-darwin", "--locked", "--edges", edges, "--prefix", "none",
            "--format", "{p}"], text=True)
        return {tuple(line.split()[:2]) for line in out.splitlines() if line.strip()}
    return tree("normal,build"), tree("normal,no-proc-macro")


def save(out, rows, docs):
    labels = {}
    for row in rows:
        key = row["name"], row["version"]
        package = docs[key]
        require(package, f"Missing original notices for {key}")
        references = {}
        for origin, body in sorted(package.items()):
            body = body.strip()
            if not body:
                continue
            tag = hashlib.sha256(body.encode()).hexdigest()[:20]
            require(labels.setdefault(tag,body) == body, "Notice identifier collision")
            references[origin] = tag
        row["notices"] = references
    out.mkdir(parents=True, exist_ok=True)
    (out / "components.json").write_text(json.dumps(rows,indent=2,sort_keys=True,ensure_ascii=False)+"\n")
    with (out / "notices.txt").open("w") as file:
        print("Package inventory and attribution index. Referenced license texts follow the index.", file=file)
        for row in rows:
            print(f"\n{row['name']} {row['version']} ({row['license']}, {row['scope']})", file=file)
            print(row["source"],file=file)
            if row.get("modified"):
                print("Modified by Work System. See the patch in the source distribution.",file=file)
            for origin,tag in row["notices"].items():
                print(f"  [{tag}] {origin}",file=file)
        for tag,body in sorted(labels.items()):
            print(f"\n------ [{tag}] ------\n{body}",file=file)


def generate(args):
    cache = Cache(args.npm, args.offline)
    rows = {key: [] for key in ("npm","cargo")}
    docs = {key: {} for key in rows}
    fallback = {}
    build, runtime = cargo_graph()
    for kind,name,version,url,scope,checksum,modified in graph():
        npm = kind == "npm"
        if npm:
            file = cache.fetch(url,checksum,True)
        else:
            file = args.cargo / f"{name}-{version}.crate"
            if not file.exists() and not args.offline:
                file.parent.mkdir(parents=True,exist_ok=True)
                subprocess.run(["curl","--proto","=https","-fsSL","--retry","3",url,"-o",str(file)],check=True)
            require(hashlib.sha256(file.read_bytes()).hexdigest()==checksum, f"Wrong crate checksum {name}")
            coord = name, "v" + version
            scope = "runtime" if coord in runtime else "development" if coord in build else "optional"
        info, package, revision, readme = read_archive(file,kind)
        require((name,version)==(info["name"],info["version"]), f"Name/version mismatch: {name}")
        expression = info.get("license")
        if (name,version)==("format","0.2.2") and not expression:
            expression="MIT"
        require(isinstance(expression,str) and expression.strip(), f"Unlicensed: {name}")
        expression=re.sub(r"\s*/\s*"," OR ",expression).replace("apache-2.0","Apache-2.0")
        item=dict(name=name,version=version,license=expression,source=url,scope=scope,
                  sha256=hashlib.sha256(file.read_bytes()).hexdigest(), lockDigest=checksum)
        if modified:
            item["modified"]=True
        if not npm and not package and re.fullmatch("[0-9a-f]{40}",revision):
            for p in sorted((SUPPORT/"cargo").glob(revision+"-*")):
                package[p.name]=p.read_text()
        # These locked archives declare a license without a standalone file.
        if npm and (name, version) == ("pako", "1.0.11"):
            with tarfile.open(file, "r:gz") as archive:
                source = text(archive.extractfile("package/lib/zlib/deflate.js").read())
                notice = source[source.index("// (C)"):source.index("var utils")].strip()
                require("This notice may not be removed" in notice, "Review pako's Zlib notice")
                package["lib/zlib/deflate.js"] = notice
        if npm and (name, version) == ("diff3", "0.0.3"):
            with tarfile.open(file, "r:gz") as archive:
                for part, stop in (("diff3.js", "var onp ="), ("onp.js", "/**")):
                    source = text(archive.extractfile("package/" + part).read())
                    header, boundary, _ = source.partition(stop)
                    require(boundary and "Copyright" in header and "Permission is hereby granted" in header,
                            f"Review the embedded MIT notice in {part}")
                    package[part] = header
        if npm and (name, version) in {("clean-git-ref", "2.0.1"), ("minimisted", "2.0.1")}:
            package["package.json"] = f"{info['author']} (package author). The package declares the {expression} license."
        if npm and not package:
            fallback[(name,version)]=readme
        if not npm:
            if name.startswith("winapi-") and name.endswith("-gnu"):
                package["winapi-MIT"] = (SUPPORT/"winapi-MIT.txt").read_text()
            if name=="selectors" and expression=="MPL-2.0":
                package["source license"]=(SUPPORT/"spdx/MPL-2.0.txt").read_text()
            authors = info.get("authors")
            if authors:
                package["Cargo.toml authors"]=", ".join(authors)
        rows[kind].append(item)
        docs[kind][name,version]=package
    for key,readme in fallback.items():
        docs["npm"][key]=npm_supplement(*key,readme,docs["npm"])
    for kind,entries in rows.items():
        for item in entries:
            key=item["name"],item["version"]
            package=docs[kind][key]
            expr=item["license"]
            if not package:
                raise ValueError(f"Missing attribution {key}")
            for ident in ("Apache-2.0","MIT","MIT-0","MPL-2.0","Zlib"):
                if ident not in re.split(r"[ ()]+",expr):
                    continue
                if ident=="MIT" and any("permission is hereby granted" in t.lower() for t in package.values()):
                    continue
                if ident=="Apache-2.0" and any("apache.org/licenses/" in t and len(t)>9000 for t in package.values()):
                    continue
                title = ident+".txt"
                full = (SUPPORT/"spdx"/title).read_text()
                if ident=="MIT":
                    full = full.replace("Copyright (c) <year> <copyright holders>","")
                package["SPDX/"+title]=full
        print(kind,len(entries))
        save(ROOT/"licenses"/kind,entries,docs[kind])


if __name__=="__main__":
    cli=argparse.ArgumentParser()
    cli.add_argument("--npm",type=Path,required=True)
    cli.add_argument("--cargo",type=Path,required=True)
    cli.add_argument("--offline",action="store_true")
    generate(cli.parse_args())
