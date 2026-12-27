"""Exercise PA-16 with a temporary Git repository and real pnpm builds."""
import base64
import hashlib
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
PACKAGER = REPO / "ops/package-included-plugins.mjs"
BUILD = """
import fs from "node:fs";
fs.mkdirSync("dist/assets", {recursive: true});
fs.copyFileSync("plugin.json", "dist/plugin.json");
for (const screen of ["file", "preview", "global"])
  fs.writeFileSync(`dist/${screen}.html`, `<!doctype html><title>${screen}</title>`);
fs.writeFileSync("dist/assets/fixture.worker.mjs", "/* pinned worker */");
"""


def run(directory, *cmd):
    return subprocess.check_output(cmd, cwd=directory, text=True).strip()


def write_json(path, data):
    path.write_text(json.dumps(data))


def fixture(root):
    run(root, "git", "init", "--quiet")
    run(root, "git", "config", "user.name", "Fixture")
    run(root, "git", "config", "user.email", "fixture@example.test")
    manager = json.loads((REPO / "package.json").read_text())["packageManager"]
    write_json(root / "package.json", {"name": "release-fixture", "private": True, "packageManager": manager})
    (root / "pnpm-workspace.yaml").write_text('packages:\n  - "plugins/*"\n')
    (root / ".gitignore").write_text("dist/\nnode_modules/\n")
    required = {"media": "png jpg jpeg gif webp svg avif bmp ico mp4 mov webm m4v mp3 wav m4a ogg flac",
                "markdown": "md markdown", "pdf": "pdf"}
    text = json.loads((REPO / "plugins/text-editor/plugin.json").read_text())
    required["text-editor"] = " ".join(t["extension"] for t in text["extensions"]["work-system"]["fileTypes"])
    for name, types in required.items():
        extensions = types.split()
        package = root / "plugins" / name
        package.mkdir(parents=True)
        screens = [{"type": kind, "resource": kind + ".html", "extensions": extensions}
                   for kind in ("file", "preview")]
        screens.append({"type": "global", "resource": "global.html"})
        write_json(package / "plugin.json", {
            "name": name, "version": "0.1.0", "description": "Release fixture",
            "extensions": {"work-system": {
                "fileTypes": [{"name": extension, "kind": "file", "extension": extension}
                              for extension in extensions],
                "screens": screens,
            }},
        })
        if name == "media":
            for screen in screens:
                (package / screen["resource"]).write_text("<!doctype html><title>Static media</title>")
        else:
            write_json(package / "package.json", {"name": f"@work-system/{name}-screen", "private": True,
                                                  "scripts": {"build": "node build.mjs"}})
            (package / "build.mjs").write_text(BUILD)
    sample = root / "plugins/example"
    sample.mkdir()
    (sample / "README.md").write_text("A third-party package example.")
    run(root, "pnpm", "install", "--lockfile-only", "--offline")
    run(root, "git", "add", ".")
    run(root, "git", "commit", "--quiet", "-m", "Fixture source")


def package_candidate(root, expected_error=None, previous=()):
    result = subprocess.run(["pnpm", "--filter", "@work-system/server", "exec", "tsx", PACKAGER, root, "pnpm", *previous],
                            cwd=REPO, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if expected_error:
        assert result.returncode and expected_error in result.stdout, result.stdout
    else:
        assert result.returncode == 0, result.stdout


def check(root):
    fixture(root)
    source = root / "plugins/pdf"
    (source / "build.mjs").write_text("throw Error('Uncommitted source ran')")
    (source / "dist").mkdir()
    (source / "dist/manual.html").write_text("Manual build")
    package_candidate(root)
    catalog = root / "apps/server/dist/included-plugins"
    accepted = (catalog / "index.json").read_bytes()
    index = json.loads(accepted)
    assert index["commit"] == run(root, "git", "rev-parse", "HEAD")
    packages = {p["name"]: p["treeSha"] for p in index["packages"]}
    assert set(packages) == {"markdown", "media", "pdf", "text-editor"}
    assert packages["media"] == run(root, "git", "rev-parse", "HEAD:plugins/media")
    for name in ("markdown", "pdf", "text-editor"):
        output = catalog / name
        assert (output / "assets/fixture.worker.mjs").read_text() == "/* pinned worker */"
        assert sorted(p.name for p in output.iterdir()) == ["assets", "file.html", "global.html", "plugin.json", "preview.html"]
        with tempfile.TemporaryDirectory() as temp:
            control = Path(temp) / name
            shutil.copytree(output, control)
            run(control, "git", "init", "--quiet", "--object-format=" + run(root, "git", "rev-parse", "--show-object-format"))
            run(control, "git", "add", "--force", ".")
            assert run(control, "git", "write-tree") == packages[name]

    # Independently compute the hash of the files saved in an older server database.
    archive = root.parent / "deployed catalog"
    catalog.rename(archive)
    def snapshot_hash(folder):
        files = sorted((f.relative_to(folder).as_posix(), base64.b64encode(f.read_bytes()).decode())
                       for f in folder.rglob("*") if f.is_file())
        return hashlib.sha256(json.dumps(files, separators=(",", ":")).encode()).hexdigest()
    deployed = [index["commit"], archive]
    expected_history = {p["name"]: snapshot_hash(archive / p["name"]) for p in index["packages"]}
    run(root, "git", "restore", "plugins/pdf/build.mjs")
    (root / "plugins/media/file.html").write_text("<!doctype html><title>Second release</title>")
    run(root, "git", "commit", "--quiet", "-am", "Next release")
    package_candidate(root, previous=deployed)
    accepted = (catalog / "index.json").read_bytes()
    history = json.loads(accepted)["history"]
    assert len(history) == len(packages)
    assert all(h["commit"] == index["commit"] and h["treeSha"] == packages[h["name"]] and
               h["snapshotSha256"] == expected_history[h["name"]] for h in history)
    second_commit = json.loads(accepted)["commit"]
    second_catalog = root.parent / "second deployed catalog"
    catalog.rename(second_catalog)
    second_media = snapshot_hash(second_catalog / "media")
    assert second_media != expected_history["media"]
    run(root, "git", "commit", "--quiet", "--allow-empty", "-m", "Third release")
    package_candidate(root, previous=[second_commit, second_catalog] * 2)
    accepted = (catalog / "index.json").read_bytes()
    chain = json.loads(accepted)["history"]
    assert len(chain) == len(packages) * 2 and all(h in chain for h in history)
    assert any(h["commit"] == second_commit and h["name"] == "media" and
               h["snapshotSha256"] == second_media for h in chain)
    package_candidate(root, "Deployed catalog commit mismatch", ["0" * 40, archive])
    old_media = archive / "media/file.html"
    old_media.write_text(old_media.read_text()+" changed")
    package_candidate(root, "hash does not match", deployed)

    media = root / "plugins/media/plugin.json"
    data = json.loads(media.read_text())
    preview = next(s for s in data["extensions"]["work-system"]["screens"] if s["type"] == "preview")
    preview["extensions"].remove("flac")
    write_json(media, data)
    run(root, "git", "commit", "--quiet", "-am", "Missing audio preview")
    package_candidate(root, "must provide File and Preview for .flac")
    run(root, "git", "restore", "--source=HEAD^", "--", "plugins/media/plugin.json")
    declaration = source / "plugin.json"
    data = json.loads(declaration.read_text())
    screens = data["extensions"]["work-system"]["screens"]
    global_screen = screens.pop()
    write_json(declaration, data)
    run(root, "git", "commit", "--quiet", "-am", "Missing Global declaration")
    package_candidate(root, "must provide File, Preview and Global")
    screens.append({**global_screen, "resource": "missing.html"})
    write_json(declaration, data)
    run(root, "git", "commit", "--quiet", "-am", "Missing screen bytes")
    package_candidate(root, "Screen resource must be a package HTML file")
    run(root, "git", "rm", "--quiet", "-r", "plugins/markdown")
    run(root, "git", "commit", "--quiet", "-m", "Missing source")
    package_candidate(root, "Missing included plugins")
    assert (catalog / "index.json").read_bytes() == accepted and (catalog / "pdf/global.html").is_file()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="Included plugin release ") as directory:
        root = Path(directory) / "release"
        root.mkdir()
        check(root)
    print("Verified four pinned packages, extension coverage, worker bytes, Git hashes, deployed history and failure preservation.")
