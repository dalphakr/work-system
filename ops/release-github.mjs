import childProcess from "node:child_process";
import { closeSync, lstatSync, openSync, unlinkSync } from "node:fs";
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

function positiveId(id) {
  if (!Number.isSafeInteger(id) || id < 1) throw Error("Invalid GitHub ID");
  return id;
}

function validLogin(login) {
  return (
    typeof login === "string" &&
    /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(login)
  );
}

function validSha(sha) {
  return typeof sha === "string" && /^[a-f0-9]{40}$/.test(sha);
}

function tagName(name) {
  if (
    typeof name !== "string" ||
    !/^[a-z0-9][a-z0-9._-]*$/i.test(name) ||
    name.includes("..")
  )
    throw Error("Invalid release tag");
  return name;
}

function assetPath(output, name) {
  if (typeof name !== "string" || !/^[a-z0-9][a-z0-9._+-]*$/i.test(name))
    throw Error("Invalid release filename");
  return join(output, name);
}

function uploadEndpoint(draft, name, repositoryId) {
  const path = draft.upload_url.replace(/\{\?name(?:,label)?\}$/, "");
  const base = "https://uploads.github.com";
  const suffix = `/releases/${draft.id}/assets`;
  if (
    path !== `${base}/repos/${repository}${suffix}` &&
    path !== `${base}/repositories/${positiveId(repositoryId())}${suffix}`
  )
    throw Error("Unexpected release upload URL");
  const url = new URL(path);
  url.searchParams.set("name", name);
  return url.href;
}

export function githubRelease({ tag, commit }, output, actions = false) {
  const repo = `repos/${repository}`;
  const android = typeof tag === "string" && tag.startsWith("android-");
  function candidate() {
    if (
      !validSha(commit) ||
      !/^(?:v\d+\.\d+\.\d+|android-v\d+\.\d+\.\d+-test\.[1-9]\d*)$/.test(
        tagName(tag),
      )
    )
      throw Error("Invalid release tag or commit");
  }

  function requireRunner() {
    if (
      actions !== true ||
      process.env.GITHUB_ACTIONS !== "true" ||
      process.env.GITHUB_REPOSITORY !== repository ||
      !(process.env.GH_TOKEN || process.env.GITHUB_TOKEN)
    )
      throw Error(
        "A repository Actions runner with a GitHub token is required",
      );
  }

  // gh reads its token from the runner environment. Never pass it in argv.
  function gh(args, options) {
    if (actions) requireRunner();
    return childProcess.execFileSync("gh", args, options);
  }
  function request(endpoint, args = [], data) {
    const result = gh(["api", "--hostname", "github.com", endpoint, ...args], {
      input: data === undefined ? undefined : JSON.stringify(data),
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: [data === undefined ? "ignore" : "pipe", "pipe", "inherit"],
    });
    return JSON.parse(result);
  }
  const api = (path, ...args) => request(`${repo}/${path}`, args);
  const write = (path, body, method = "POST") =>
    request(`${repo}/${path}`, ["--method", method, "--input", "-"], body);

  let publisherId;
  let publisherLogin;
  function publisher() {
    if (actions) throw Error("This operation requires a local publisher");
    const membership = request(membershipPath);
    publisherId = requirePublisher(membership, publisherId);
    publisherLogin = membership.user.login;
    return publisherId;
  }
  function authorizeTransfer() {
    if (actions) requireRunner();
    else publisher();
  }
  function checkPolicy() {
    checkReleasePolicy(
      request(repo),
      () => api("immutable-releases").enabled === true,
    );
  }
  const latest = () => api("releases/latest");
  const release = (id) => api(`releases/${positiveId(id)}`);
  function checkDraft(draft, id) {
    candidate();
    if (
      draft.id !== positiveId(id) ||
      draft.draft !== true ||
      draft.tag_name !== tag ||
      draft.target_commitish !== commit ||
      draft.prerelease !== android
    )
      throw Error("Draft release identity mismatch");
    return draft;
  }

  function tagObject(name, ref = api(`git/ref/tags/${tagName(name)}`)) {
    if (ref.ref !== `refs/tags/${name}` || !validSha(ref.object?.sha))
      throw Error("Unexpected tag reference");
    return ref.object;
  }
  function annotation(name, sha) {
    const object = api(`git/tags/${sha}`);
    if (
      object.sha !== sha ||
      object.tag !== name ||
      object.object?.type !== "commit" ||
      !validSha(object.object.sha)
    )
      throw Error("Unexpected annotated tag");
    return object;
  }
  function reservation() {
    candidate();
    const ref = tagObject(tag);
    if (ref.type !== "tag") throw Error("Expected an annotated release tag");
    const object = annotation(tag, ref.sha);
    if (
      object.object.sha !== commit ||
      typeof object.message !== "string" ||
      !object.message.trim()
    )
      throw Error("Unexpected release reservation");
    return object.message.trimEnd();
  }

  return {
    publisher,
    checkPolicy,
    latest,
    release,
    reservation,
    assertActor(login, id) {
      positiveId(id);
      if (!validLogin(login)) throw Error("Invalid GitHub actor");
      const actor = api(`collaborators/${login}/permission`);
      if (
        actor.user?.id !== id ||
        actor.user.login !== login ||
        !["admin", "maintain", "write"].includes(actor.permission) ||
        actor.user.permissions?.push === false
      )
        throw Error("The GitHub actor must have repository write access");
      // The installation token has repository metadata access, but cannot
      // read private user memberships. An organization collaborator with
      // retained write access can still have become an outside collaborator.
      function listed(affiliation) {
        const pages = api(
          `collaborators?affiliation=${affiliation}&per_page=100`,
          "--paginate",
          "--slurp",
        );
        if (
          !Array.isArray(pages) ||
          !pages.length ||
          !pages.every(Array.isArray)
        )
          throw Error("Cannot verify collaborator affiliation.");
        return pages.flat().some((user) => user.id === id);
      }
      if (!listed("all") || listed("outside"))
        throw Error("Publication requires an organization member.");
    },
    target(draftId, reserved = false) {
      const refs = api(`git/matching-refs/tags/${tagName(tag)}`);
      const releases = api(
        "releases?per_page=100",
        "--paginate",
        "--slurp",
      ).flat();
      return {
        main: api("commits/main").sha,
        latest: latest().tag_name,
        existing:
          (reserved !== true &&
            refs.some((ref) => ref.ref === `refs/tags/${tag}`)) ||
          releases.some((item) => item.tag_name === tag && item.id !== draftId),
      };
    },
    byTag: (name) => api(`releases/tags/${tagName(name)}`),
    tagCommit(name) {
      const object = tagObject(name);
      if (object.type === "tag") return annotation(name, object.sha).object.sha;
      if (object.type !== "commit") throw Error("Expected a release commit");
      return object.sha;
    },
    reserve(message) {
      candidate();
      if (
        typeof message !== "string" ||
        !message.trim() ||
        message.includes("\0")
      )
        throw Error("Invalid release reservation message");
      const id = publisher();
      if (!validLogin(publisherLogin)) throw Error("Invalid tagger login");
      const object = write("git/tags", {
        tag,
        message,
        object: commit,
        type: "commit",
        tagger: {
          name: publisherLogin,
          email: `${id}+${publisherLogin}@users.noreply.github.com`,
          date: new Date().toISOString(),
        },
      });
      if (
        !validSha(object.sha) ||
        object.tag !== tag ||
        object.object?.type !== "commit" ||
        object.object.sha !== commit ||
        object.message?.trimEnd() !== message.trimEnd()
      )
        throw Error("Unexpected release tag object");
      // POST creates a new ref or fails. Never move an existing reservation.
      publisher();
      const created = write("git/refs", {
        ref: `refs/tags/${tag}`,
        sha: object.sha,
      });
      const ref = tagObject(tag, created);
      if (ref.type !== "tag" || ref.sha !== object.sha)
        throw Error("Unexpected release reservation reference");
    },
    dispatch() {
      candidate();
      publisher();
      // The CLI handles both an empty dispatch response and run metadata.
      gh(
        [
          "workflow",
          "run",
          "release.yml",
          "--repo",
          `github.com/${repository}`,
          "--ref",
          "main",
          "--raw-field",
          `tag=${tag}`,
        ],
        { stdio: ["ignore", "ignore", "inherit"] },
      );
    },
    create(carried, optional) {
      candidate();
      const { title, body, prerelease } = optional ?? {
        title: `Work System ${tag.slice(1)}`,
        body: releaseNotes(tag, carried),
        prerelease: false,
      };
      if (
        typeof title !== "string" ||
        !title.trim() ||
        typeof body !== "string" ||
        !body.trim() ||
        prerelease !== android
      )
        throw Error("Invalid draft release details");
      publisher();
      const draft = write("releases", {
        tag_name: tag,
        target_commitish: commit,
        name: title,
        body,
        draft: true,
        prerelease,
      });
      checkDraft(draft, draft.id);
      console.log("Draft", draft.id);
      return draft.id;
    },
    upload(id, name) {
      const file = assetPath(output, name);
      authorizeTransfer();
      if (!lstatSync(file).isFile())
        throw Error("Expected a regular release file");
      const draft = checkDraft(release(id), id);
      const url = uploadEndpoint(draft, name, () => request(repo).id);
      request(url, [
        "--method",
        "POST",
        "--header",
        "Content-Type: application/octet-stream",
        "--input",
        file,
      ]);
    },
    download(id, asset) {
      const file = assetPath(output, asset.name);
      positiveId(asset.id);
      authorizeTransfer();
      const source = release(id);
      if (
        source.id !== id ||
        !source.assets.some(
          (item) =>
            item.id === asset.id &&
            item.name === asset.name &&
            item.state === "uploaded",
        )
      )
        throw Error("Unexpected release asset");
      // Never follow a filename or API URL from a response. Keep binary data
      // and redirect details out of process buffers and workflow logs.
      const fd = openSync(file, "wx", 0o600);
      try {
        gh(
          [
            "api",
            "--hostname",
            "github.com",
            `${repo}/releases/assets/${asset.id}`,
            "--header",
            "Accept: application/octet-stream",
          ],
          { stdio: ["ignore", fd, "ignore"] },
        );
      } catch {
        unlinkSync(file);
        throw Error("Release asset download failed");
      } finally {
        closeSync(fd);
      }
    },
    removeStarter(id, asset) {
      requireRunner();
      const draft = checkDraft(release(id), id);
      const item = draft.assets.find((a) => a.id === positiveId(asset.id));
      if (
        !item ||
        item.name !== asset.name ||
        item.state !== "starter" ||
        item.size !== 0 ||
        item.uploader?.id !== 41898282 ||
        android
      )
        throw Error("Unexpected unfinished upload.");
      gh(
        [
          "api",
          "--hostname",
          "github.com",
          `${repo}/releases/assets/${item.id}`,
          "--method",
          "DELETE",
        ],
        { stdio: ["ignore", "ignore", "inherit"] },
      );
    },
    promote(id, prerelease = false, verify) {
      requireRunner();
      if (prerelease !== android) throw Error("Unexpected release channel");
      verify(checkDraft(release(id), id));
      write(
        `releases/${id}`,
        {
          draft: false,
          prerelease,
          make_latest: prerelease ? "false" : "true",
        },
        "PATCH",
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
