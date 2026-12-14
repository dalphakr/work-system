import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  checksums,
  dockerArchive,
  installers,
  repository,
  requirePublisher,
  sha256,
} from "./release-assets.mjs";

export function githubRelease({ tag, commit }, output) {
  function api(endpoint, ...args) {
    const result = execFileSync(
      "gh",
      [
        "api",
        "--hostname",
        "github.com",
        endpoint === "user" || endpoint.startsWith("https:")
          ? endpoint
          : `repos/${repository}/${endpoint}`,
        ...args,
      ],
      {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    return JSON.parse(result);
  }
  const viewer = () => api("user");
  const immutable = () => api("immutable-releases").enabled === true;
  const latest = () => api("releases/latest");
  const release = (id) => api("releases/" + id);
  let uploadUrl;
  return {
    viewer,
    immutable,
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
      requirePublisher(viewer());
      const version = tag.slice(1);
      const base = `https://github.com/${repository}/releases/download/${tag}`;
      const notes = [
        "Apple Silicon Mac · macOS 15 이상",
        `- [통합형 Work System Server](${base}/${installers[1].file}) · 이 Mac에서 워크스페이스 운영`,
        `- [접속용 Work System](${base}/${installers[0].file}) · 기존 워크스페이스에 참여`,
        `- [Linux 서버 빌드용 소스](${base}/${dockerArchive}) · [SHA-256](${base}/${checksums})`,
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
      requirePublisher(viewer());
      if (!uploadUrl.pathname.endsWith("/releases/" + id + "/assets"))
        throw Error("Unexpected release upload path");
      uploadUrl.searchParams.set("name", name);
      api(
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
      requirePublisher(viewer());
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
