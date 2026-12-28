import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  checksums,
  dockerArchive,
  installers,
  organizationId,
  repository,
  requirePublisher,
  sha256,
} from "./release-assets.mjs";

const membershipPath = "user/memberships/orgs/dalphakr";

export function checkReleasePolicy(repo, immutable) {
  if (repo.owner?.id !== organizationId || repo.permissions?.push !== true)
    throw Error("Publishing requires write access to dalphakr/work-system.");
  // GitHub exposes the repository setting only to administrators. Every
  // publisher verifies the actual immutable release returned after promotion.
  if (repo.permissions.admin === true) {
    if (!immutable())
      throw Error("Enable immutable releases before publishing.");
  } else if (repo.permissions.admin !== false) {
    throw Error("Cannot determine repository permissions.");
  }
}

export function githubRelease({ tag, commit }, output) {
  function request(endpoint, ...args) {
    const result = execFileSync(
      "gh",
      ["api", "--hostname", "github.com", endpoint, ...args],
      {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    return JSON.parse(result);
  }
  const repo = "repos/" + repository;
  const api = (path, ...args) => request(repo + "/" + path, ...args);
  let publisherId;
  function publisher() {
    publisherId = requirePublisher(request(membershipPath), publisherId);
    return publisherId;
  }
  function checkPolicy() {
    checkReleasePolicy(
      request(repo),
      () => api("immutable-releases").enabled === true,
    );
  }
  const latest = () => api("releases/latest");
  const release = (id) => api("releases/" + id);
  let uploadUrl;
  return {
    publisher,
    checkPolicy,
    target(draftId) {
      const main = api("commits/main").sha;
      const latestTag = latest().tag_name;
      const refs = api("git/matching-refs/tags/" + tag);
      const releases = api(
        "releases?per_page=100",
        "--paginate",
        "--slurp",
      ).flat();
      return {
        main,
        latest: latestTag,
        existing:
          refs.some((ref) => ref.ref === "refs/tags/" + tag) ||
          releases.some((item) => item.tag_name === tag && item.id !== draftId),
      };
    },
    create() {
      publisher();
      const version = tag.slice(1);
      const base = `https://github.com/${repository}/releases/download/${tag}`;
      const notes = [
        "Both Mac apps require Apple silicon and macOS 15 or later.",
        "",
        "If you use Work System 0.1.1685 or earlier to join a workspace, install the latest Work System app manually once. Future updates come directly from GitHub Releases.",
        "",
        "If you use Work System Server 0.1.1675 or earlier, install the latest Work System Server manually once to enable automatic updates.",
        "",
        `- [Work System Server](${base}/${installers[1].file}) · Host a workspace on this Mac`,
        `- [Work System](${base}/${installers[0].file}) · Join an existing workspace`,
        `- [Source for building the Linux server](${base}/${dockerArchive}) · [SHA-256 checksums](${base}/${checksums})`,
        `- [Elastic License 2.0](${base}/LICENSE) · [NOTICE](${base}/NOTICE) · [Third-party notices](${base}/THIRD-PARTY-NOTICES.txt)`,
        `- [CycloneDX SBOM](${base}/sbom.cdx.json) · [Corresponding sources](${base}/Work-System-Third-Party-Sources.tar.gz)`,
        `- Signed updates for [Work System](${base}/${installers[0].updateFile}) and [Work System Server](${base}/${installers[1].updateFile})`,
      ].join("\n");
      const draft = api(
        "releases",
        "-X",
        "POST",
        "-f",
        "tag_name=" + tag,
        "-f",
        "target_commitish=" + commit,
        "-f",
        "name=Work System " + version,
        "-f",
        "body=" + notes,
        "-F",
        "draft=true",
        "-F",
        "prerelease=false",
      );
      if (!draft.draft) throw Error("GitHub did not create a draft");
      uploadUrl = new URL(draft.upload_url.split("{")[0]);
      if (uploadUrl.origin !== "https://uploads.github.com")
        throw Error("Unexpected release upload host");
      console.log("Draft", draft.id);
      return draft.id;
    },
    upload(id, name) {
      publisher();
      if (!uploadUrl.pathname.endsWith("/releases/" + id + "/assets"))
        throw Error("Unexpected release upload path");
      uploadUrl.searchParams.set("name", name);
      request(
        uploadUrl.href,
        "--method",
        "POST",
        "--header",
        "Content-Type: application/octet-stream",
        "--input",
        join(output, name),
      );
    },
    release,
    latest,
    promote(id) {
      publisher();
      api(
        "releases/" + id,
        "-X",
        "PATCH",
        "-F",
        "draft=false",
        "-f",
        "make_latest=true",
      );
    },
  };
}

export async function verifyDownloads(assets) {
  for (const asset of assets) {
    const url = `https://github.com/${repository}/releases/latest/download/${asset.name}`;
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(url, {
          signal: AbortSignal.timeout(300000),
        });
        if (
          !response.ok ||
          !response.body ||
          "sha256:" + (await sha256(response.body)) !== asset.digest
        )
          throw Error("Public download mismatch: " + asset.name);
        console.log("Verified", url);
        break;
      } catch (error) {
        if (attempt === 2) throw error;
        await delay(5000);
      }
    }
  }
}
