import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  checksums,
  dockerArchive,
  downloadUrl,
  installers,
  organizationId,
  repository,
  requirePublisher,
  sha256,
  targetsFile,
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

function productTag(tag, carried, name) {
  const app = installers.find((item) =>
    [item.file, item.updateFile].includes(name),
  );
  const target = name === dockerArchive ? "docker" : app?.target;
  return carried[target]?.entry.tag ?? tag;
}

export function releaseNotes(tag, carried = {}) {
  const base = `https://github.com/${repository}/releases/download/${tag}`;
  const link = (title, file) => {
    const origin = productTag(tag, carried, file);
    return `[${title} ${origin.slice(1)}](${downloadUrl(origin, file)})`;
  };
  const sources = [
    ...new Set(Object.values(carried).map(({ entry }) => entry.tag)),
  ];
  return [
    "Both Mac apps require Apple silicon and macOS 15 or later.",
    "",
    "If you use Work System 0.1.1685 or earlier to join a workspace, install the latest Work System app manually once. Future updates come directly from GitHub Releases.",
    "",
    "If you use Work System Server 0.1.1675 or earlier, install the latest Work System Server manually once to enable automatic updates.",
    "",
    `- ${link("Work System Server", installers[1].file)} · Host a workspace on this Mac`,
    `- ${link("Work System", installers[0].file)} · Join an existing workspace`,
    `- ${link("Linux server source", dockerArchive)} · Build the server with Docker`,
    `- [Product versions](${base}/${targetsFile}) · [SHA-256 checksums](${base}/${checksums})`,
    `- [Elastic License 2.0](${base}/LICENSE) · [NOTICE](${base}/NOTICE) · [Third-party notices](${base}/THIRD-PARTY-NOTICES.txt)`,
    `- [CycloneDX SBOM](${base}/sbom.cdx.json) · [Corresponding sources](${base}/Work-System-Third-Party-Sources.tar.gz)`,
    ...sources.map(
      (origin) =>
        `- [Notices, SBOM and corresponding sources for ${origin}](https://github.com/${repository}/releases/tag/${origin})`,
    ),
    `- Signed updates for [Work System](${base}/${installers[0].updateFile}) and [Work System Server](${base}/${installers[1].updateFile})`,
  ].join("\n");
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
      const refs = api("git/matching-refs/tags/" + tag);
      const releases = api(
        "releases?per_page=100",
        "--paginate",
        "--slurp",
      ).flat();
      return {
        main: api("commits/main").sha,
        latest: latest().tag_name,
        existing:
          refs.some((ref) => ref.ref === "refs/tags/" + tag) ||
          releases.some((item) => item.tag_name === tag && item.id !== draftId),
      };
    },
    byTag: (name) => api("releases/tags/" + name),
    tagCommit(name) {
      const ref = api(`git/ref/tags/${name}`);
      if (ref.ref !== `refs/tags/${name}`)
        throw Error("Unexpected tag reference");
      let object = ref.object;
      if (object.type === "tag") {
        const tag = api(`git/tags/${object.sha}`);
        if (tag.tag !== name || tag.sha !== object.sha)
          throw Error("Unexpected annotated tag");
        object = tag.object;
      }
      if (object.type !== "commit") throw Error("Expected a release commit");
      return object.sha;
    },
    create(carried) {
      publisher();
      const version = tag.slice(1);
      const notes = releaseNotes(tag, carried);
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

export async function verifyDownloads(
  assets,
  tag,
  carried = {},
  request = fetch,
) {
  for (const asset of assets) {
    const origin = productTag(tag, carried, asset.name);
    const urls = [
      `https://github.com/${repository}/releases/latest/download/${asset.name}`,
    ];
    if (
      asset.name === dockerArchive ||
      installers.some((app) => app.file === asset.name)
    )
      urls.push(downloadUrl(origin, asset.name));
    for (const url of urls) {
      for (let attempt = 0; ; attempt++) {
        try {
          const response = await request(url, {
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
}
