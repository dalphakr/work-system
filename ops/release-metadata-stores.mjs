import { validRelease } from "../apps/desktop/native/updates/manifest.mjs";

const applications = {
  iphone: { name: "iPhone", id: "app.work-system.mobile" },
  ipad: { name: "iPad", id: "app.work-system.ipad" },
  android: { name: "Android", id: "app.worksystem.mobile" },
};

async function listing(url, request) {
  const response = await request(url, {
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (response.status === 404) return null;
  if (!response.ok)
    throw Error(`Store lookup failed with status ${response.status}`);
  return response;
}

async function appStore(bundle, request) {
  const response = await listing(
    `https://itunes.apple.com/lookup?bundleId=${bundle}&country=kr`,
    request,
  );
  if (!response) return null;
  const data = await response.json();
  if (data.resultCount === 0) return null;
  const app = data.results?.[0];
  if (
    data.resultCount !== 1 ||
    data.results?.length !== 1 ||
    app?.kind !== "software" ||
    app.bundleId !== bundle ||
    !URL.canParse(app.trackViewUrl) ||
    !Number.isSafeInteger(app.trackId) ||
    app.trackId <= 0 ||
    !(Date.parse(app.currentVersionReleaseDate) <= Date.now())
  )
    return null;
  const page = new URL(app.trackViewUrl);
  if (
    page.origin !== "https://apps.apple.com" ||
    !page.pathname.endsWith(`/id${app.trackId}`)
  )
    return null;
  return {
    version: app.version,
    url: `https://apps.apple.com/kr/app/id${app.trackId}`,
  };
}

// Google Play does not consistently show a version field. Require the
// publisher's exact version and build in the public English release notes.
// Ignore arbitrary page matches, review text, scripts and search snippets.
async function playStore(packageName, request) {
  const url = `https://play.google.com/store/apps/details?id=${packageName}`;
  const response = await listing(`${url}&hl=en&gl=KR`, request);
  if (!response) return null;
  const html = (await response.text()).replace(
    /<script\b[^>]*>[\s\S]*?<\/script>/gi,
    "",
  );
  const canonical = html.match(
    /<link\b(?=[^>]*\brel="canonical")[^>]*\bhref="([^"]+)"/i,
  )?.[1];
  if (canonical !== url) return null;
  const section = html.match(
    /<h2\b[^>]*>\s*What(?:[’']|&#39;)s new\s*<\/h2>([\s\S]*?)(?:<\/section>|<h2\b)/i,
  )?.[1];
  const marker = section
    ?.replace(/<[^>]*>/g, "\n")
    .trim()
    .match(/^Work System ([\d.]+) \(([a-f0-9]{12})\)(?:[ \t]*\r?\n|$)/);
  if (!marker) return null;
  return { version: marker[1], build: marker[2], url };
}

export async function storeTargets(releases, approvals, verifyTag, request) {
  const result = {};
  for (const [target, app] of Object.entries(applications)) {
    const approval = approvals[target]?.trim();
    if (!approval) continue;
    if (!/^[1-9]\d*(?:\s*,\s*[1-9]\d*)*$/.test(approval))
      throw Error(`Invalid approved release IDs for ${target}`);
    const ids = new Set(approval.split(/\s*,\s*/));
    const prefix = `${target}-v`;
    const eligible = [];
    for (const release of releases) {
      if (
        !ids.has(String(release.id)) ||
        !release.tag_name.startsWith(prefix) ||
        release.assets.length !== 0
      )
        continue;
      const version = release.tag_name.slice(prefix.length);
      const build = release.target_commitish.slice(0, 12);
      if (
        release.name === `Work System for ${app.name} ${version}` &&
        validRelease({ version, build })
      )
        eligible.push({ release, version, build });
    }
    if (!eligible.length) continue;
    const live =
      target === "android"
        ? await playStore(app.id, request)
        : await appStore(app.id, request);
    if (!live) continue;
    const match = eligible.find(
      (item) =>
        item.version === live.version &&
        (target !== "android" || live.build === item.build),
    );
    if (!match) continue;
    const { release, version } = match;
    await verifyTag(release);
    result[target] = {
      version,
      tag: release.tag_name,
      url: live.url,
      commit: release.target_commitish,
    };
  }
  return result;
}
