import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import { mediaUrl, ownView } from "../src/features/plugins/media.ts";
import { resourceCsp } from "../src/features/plugins/sandbox.ts";

test("a Media renewal gets a new URL for the same server view and URI", async (t) => {
  const input = { uri: "ws-file://project/images/sample.png" };
  const grant = { viewId: "local-ui", hostViewId: "authenticated-view" };
  let issue = 0;
  const fetch = t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(path, "/api/commands/plugin.mediaUrl");
    assert.deepEqual(JSON.parse(options.body), {
      ...input,
      viewId: grant.hostViewId,
    });
    assert.equal(options.credentials, "same-origin");
    return Response.json({
      url: `https://work.test/media/${++issue}`,
      expiresAt: new Date(Date.now() + 600000).toISOString(),
    });
  });
  const signal = new AbortController().signal;
  assert.notEqual(
    (await mediaUrl(grant, input, signal)).url,
    (await mediaUrl(grant, input, signal)).url,
  );
  await assert.rejects(
    mediaUrl(grant, { ...input, viewId: "different-view" }, signal),
  );
  await assert.rejects(
    mediaUrl(grant, { uri: "https://work.test/file" }, signal),
  );
  assert.equal(fetch.mock.callCount(), 2);
});
test("media size comes from the authorized ticket and remains optional with older hosts", async () => {
  const grant = { viewId: "bound" };
  const input = { uri: "attachment://authorized-photo" };
  const controller = new AbortController();
  const issue = (byteSize) =>
    mediaUrl(grant, input, controller.signal, async () => ({
      url: "https://work.test/photo",
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      byteSize,
    }));
  assert.equal((await issue(250880)).byteSize, 250880);
  assert.equal((await issue()).byteSize, undefined);
  await assert.rejects(issue(-1));
});
function viewerScript(html) {
  const scripts = JSDOM.fragment(html).querySelectorAll("script");
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].hasAttribute("src"), false);
  return scripts[0].textContent;
}

test("the Media fixture extracts exactly one inline script using HTML tag boundaries", () => {
  const source = 'const text = "</script-extra>";';
  assert.equal(
    viewerScript(`<!-- <script>ignored</script> --><script-extra></script-extra>
      <ScRiPt data-label="a>b">${source}</SCRIPT >`),
    source,
  );
  assert.throws(() => viewerScript('<script src="other.js"></script>'));
  assert.throws(() => viewerScript("<script></script><SCRIPT></SCRIPT>"));
});

test("Media reports only explicit absolute SVG dimensions from the displayed resource", async () => {
  const html = await readFile(
    new URL("../../../plugins/media/viewer.html", import.meta.url),
    "utf8",
  );
  const script = viewerScript(html);
  const info = {};
  let fullscreen = true;
  const view = { classList: { contains: () => fullscreen } };
  const context = {
    document: {
      querySelector: (key) =>
        key === "main" ? view : key === "#image-info" ? info : {},
    },
    window: { addEventListener() {}, parent: { postMessage() {} } },
    ResizeObserver: class {
      observe() {}
    },
    setTimeout() {},
    TextDecoder,
  };
  runInNewContext(script, context);
  // Simulate a decoder that reports 300 × 150 even for an unsized image.
  const image = { naturalWidth: 300, naturalHeight: 150 };
  function report(source) {
    context.checkSvgDimensions(image, new TextEncoder().encode(source));
    context.reportImage(image, 2048, "svg");
    return info.textContent;
  }
  const root = '<svg xmlns="http://www.w3.org/2000/svg"';
  const explicit = `${root} height='150px' width='300'/>`;
  assert.equal(report(explicit), "300 × 150 · 2 KB");
  assert.equal(
    report(`<?xml version="1.0"?>\n<!-- size -->${explicit}`),
    "300 × 150 · 2 KB",
  );
  assert.equal(
    report(`<!DOCTYPE svg SYSTEM "unresolved">${explicit}`),
    "300 × 150 · 2 KB",
  );
  assert.equal(report(explicit.replace("2000/svg", "other")), "2 KB");
  assert.equal(report(`${root} width="300" height="150"`), "2 KB");
  for (const attrs of [
    'viewBox="0 0 300 150"',
    'width="300"',
    'width="100%" height="100%"',
    'width="0" height="150"',
    'width="1e999" height="150"',
    'width="300" height="auto"',
    'data-width="300" height="150"',
    'aria-label=\'width="300" height="150"\'',
  ]) {
    assert.equal(report(`${root} ${attrs}/>`), "2 KB", attrs);
  }
  assert.equal(report(`${root}>${explicit}</svg>`), "2 KB");
  assert.equal(report(`<!-- ${explicit} -->${root}/>`), "2 KB");
  context.reportImage(image, 2048, "png");
  assert.equal(info.textContent, "300 × 150 · 2 KB");
  fullscreen = false;
  info.textContent = "";
  assert.equal(report(explicit), "");
});

test("media renderers receive neither expired nor malformed URLs", async (t) => {
  let value = {
    url: "https://work.test/media/1",
    expiresAt: "2000-01-01T00:00:00Z",
  };
  t.mock.method(globalThis, "fetch", async () => Response.json(value));
  const issue = () =>
    mediaUrl(
      { viewId: "view" },
      { uri: "attachment://id" },
      new AbortController().signal,
    );
  await assert.rejects(issue(), /expired/);
  value = { url: "javascript:void(0)", expiresAt: "2099-01-01T00:00:00Z" };
  await assert.rejects(issue());
});
test("teardown during open releases the issued server grant exactly once", async (t) => {
  const opened = Promise.withResolvers();
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path, options) => {
    calls.push([path, JSON.parse(options.body)]);
    return Response.json({ ok: true });
  });
  const lease = ownView(opened.promise);
  const close = lease.close();
  opened.resolve({ viewId: "local", hostViewId: "server" });
  await Promise.all([close, lease.close()]);
  assert.deepEqual(calls, [
    ["/api/commands/plugin.closeView", { viewId: "server" }],
  ]);
});
test("workspace media sources only extend the image and media policies", () => {
  const csp = resourceCsp({ resourceDomains: ["https://assets.test"] }, [
    "https://workspace.test",
    "http://127.0.0.1:43210",
  ]);
  const directives = csp
    .split("; ")
    .filter((line) => line.includes("workspace.test"));
  assert.equal(directives.length, 2);
  assert.ok(
    directives.every(
      (line) =>
        /^(?:img|media)-src /.test(line) && line.includes("127.0.0.1:43210"),
    ),
  );
});

test("a guest can compile its packaged WebAssembly but not evaluate strings", () => {
  assert.ok(!resourceCsp({}).includes("'wasm-unsafe-eval'"));
  const script = resourceCsp({ fileEngine: true })
    .split("; ")
    .find((line) => line.startsWith("script-src "));
  assert.ok(script?.split(" ").includes("'wasm-unsafe-eval'"));
  assert.ok(!script?.split(" ").includes("'unsafe-eval'"));
});

test("closing a Dev Global returns the bound grant once to its issuing runtime", async (t) => {
  const server = t.mock.method(globalThis, "fetch", () => assert.fail());
  const calls = [];
  const opened = Promise.withResolvers();
  const lease = ownView(opened.promise, async (input) => {
    calls.push(input);
  });
  const closing = lease.close();
  opened.resolve({
    viewId: "local-process-handle",
    hostViewId: "authenticated-server-view",
  });
  await Promise.all([closing, lease.close()]);
  assert.deepEqual(calls, [{ viewId: "authenticated-server-view" }]);
  assert.equal(server.mock.callCount(), 0);
});

test("native playback accepts only media grants from the active registration or gateway", async () => {
  const { serverMediaPath } = await import(
    "../src/features/plugins/media-surface.ts"
  );
  const origins = ["https://workspace.test", "http://localhost:4999"];
  const path = "/api/plugin-media/66d80be2-3971-44bd-be9e-f949ddc72eeb";
  for (const origin of origins)
    assert.equal(serverMediaPath(origin + path, origins), path);
  const local = "/api/local-media/" + "X".repeat(43);
  const gateway = origins[1];
  assert.equal(serverMediaPath(gateway + local, origins, gateway), local);
  assert.equal(serverMediaPath(gateway + local, origins), undefined);
  const tablet = `/api/local-media/${"a9".repeat(32)}`;
  assert.equal(
    serverMediaPath(gateway + tablet, origins, gateway, true),
    tablet,
  );
  assert.equal(serverMediaPath(gateway + tablet, origins, gateway), undefined);
  assert.equal(
    serverMediaPath(gateway + local, origins, gateway, true),
    undefined,
  );
  for (const address of [
    origins[0] + tablet,
    gateway + tablet + "?extra",
    gateway + tablet + "x",
    gateway + tablet.slice(0, -1),
  ]) {
    assert.equal(serverMediaPath(address, origins, gateway, true), undefined);
  }
  for (const address of [
    origins[0] + local,
    gateway + local + "x",
    gateway + local + "?extra",
    gateway + local + "#link",
    gateway + local.slice(0, -1),
  ]) {
    assert.equal(serverMediaPath(address, origins, gateway), undefined);
  }
  for (const url of [
    "https://other.test" + path,
    "https://user@workspace.test" + path,
    origins[0] + path + "?q=x",
    origins[0] + path + "#foo",
    origins[0] + "/api/commands/me.get",
    origins[0] + "/api/plugin-media/------------------------------------",
  ])
    assert.equal(serverMediaPath(url, origins), undefined);
});

test("the package can position only the player bound to its file; closing its grant stops playback", async (t) => {
  const { mediaSurface } = await import(
    "../src/features/plugins/media-surface.ts"
  );
  const elements = [];
  const makeElement = (tag) => {
    const attrs = new Map();
    return {
      dataset: {},
      tag,
      children: [],
      append(...nodes) {
        this.children.push(...nodes);
      },
      get isConnected() {
        return !this.removed;
      },
      get valueAsNumber() {
        return Number(this.value);
      },
      volume: 1,
      muted: false,
      style: {},
      paused: true,
      currentTime: 0,
      playbackRate: 1,
      async play() {
        this.paused = false;
      },
      ended: false,
      loaded: 0,
      removed: false,
      setAttribute: (k, v) => attrs.set(k, v),
      getAttribute: (k) => attrs.get(k),
      removeAttribute: (k) => attrs.delete(k),
      pause() {
        this.paused = true;
      },
      load() {
        this.loaded++;
      },
      remove() {
        this.removed = true;
      },
    };
  };
  const properties = {
    window: {
      location: { origin: "https://workspace.test" },
      setTimeout,
      clearTimeout,
    },
    HTMLVideoElement: class {},
    document: { createElement: makeElement },
  };
  const cleanups = [];
  for (const [key, value] of Object.entries(properties)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    cleanups.push(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  const parentElement = {
    dataset: { slot: "plugin-media-surface" },
    append: (p) => elements.push(p),
  };
  const uri = "attachment://test-audio";
  let saved;
  const store = {
    read: () => saved,
    save: (state) => {
      saved = state;
    },
  };
  const newSurface = () =>
    mediaSurface(
      { parentElement, isConnected: true, clientWidth: 400, clientHeight: 160 },
      { name: "audio.ogg", resourceUri: uri },
      () => {},
      store,
    );
  const player = newSurface();
  const abort = new AbortController();
  t.after(() => {
    player.invalidate();
    for (const restore of cleanups) restore();
  });
  const path = "/api/plugin-media/66d80be2-3971-44bd-be9e-f949ddc72eeb";
  const token = {
    url: properties.window.location.origin + path,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  };
  const show = {
    uri,
    kind: "audio",
    bounds: { x: 12, y: 14, width: 360, height: 64 },
  };
  assert.throws(() => player.show(show));
  assert.equal(
    player.ticket("attachment://another", token, abort.signal),
    false,
  );
  assert.equal(player.ticket(uri, token, abort.signal), true);
  assert.throws(() => player.show({ ...show, kind: "video" }));
  assert.throws(() => player.show({ ...show, url: "https://other.test" }));
  player.show(show);
  const [surface] = elements;
  const [audio, label] = surface.children;
  const [volume] = label.children;
  assert.equal(audio.getAttribute("src"), path);
  assert.equal(audio.getAttribute("aria-label"), "audio.ogg");
  assert.equal(audio.controls, true);
  assert.equal(label.textContent, "Volume");
  assert.equal(volume.type, "range");
  assert.equal(volume.value, "100");
  audio.currentTime = 9;
  volume.value = "45";
  volume.oninput();
  assert.equal(audio.volume, 0.45);
  player.show({ ...show, bounds: { ...show.bounds, width: 900 } });
  assert.equal(elements.length, 1);
  assert.equal(audio.currentTime, 9);
  assert.equal(surface.style.width, "400px");
  const renewed = token.url.replace("66d80be2", "77d80be2");
  assert.equal(
    player.ticket(uri, { ...token, url: renewed }, abort.signal),
    true,
  );
  player.show(show);
  audio.currentTime = 0;
  audio.onloadedmetadata();
  assert.equal(audio.currentTime, 9);
  assert.equal(audio.volume, 0.45);
  assert.equal(volume.value, "45");
  // While metadata is loading the browser reports 0, paused and default rate.
  // A second renewal must carry the original snapshot through that interval.
  audio.playbackRate = 1.5;
  audio.paused = false;
  for (const prefix of ["88", "99"]) {
    const next = renewed.replace("77d80be2", prefix + "d80be2");
    assert.equal(
      player.ticket(uri, { ...token, url: next }, abort.signal),
      true,
    );
    player.show(show);
    audio.currentTime = 0;
    audio.playbackRate = 1;
    audio.paused = true;
  }
  audio.onloadedmetadata();
  assert.equal(audio.currentTime, 9);
  assert.equal(audio.paused, false);
  assert.equal(audio.playbackRate, 1.5);
  assert.equal(audio.volume, 0.45);
  audio.pause();
  audio.currentTime = 4;
  assert.equal(player.ticket(uri, token, abort.signal), true);
  player.show(show);
  const lateMetadata = audio.onloadedmetadata;
  audio.currentTime = 0;
  audio.playbackRate = 1;
  audio.onloadedmetadata();
  assert.equal(audio.paused, true);
  assert.equal(audio.currentTime, 4);
  assert.equal(audio.playbackRate, 1.5);
  audio.muted = true;
  audio.onvolumechange();
  assert.equal(volume.value, "0");
  volume.value = "100";
  volume.oninput();
  assert.equal(audio.muted, false);
  assert.equal(audio.volume, 1);
  assert.equal(elements.length, 1);
  audio.readyState = 1;
  audio.onseeked();
  assert.deepEqual(saved, {
    type: "media",
    time: 4,
    rate: 1.5,
    volume: 1,
    muted: false,
  });
  abort.abort();
  lateMetadata();
  assert.equal(audio.paused, true);
  assert.equal(audio.removed, true);
  assert.equal(surface.removed, true);
  assert.equal(audio.loaded, 1);
  const back = newSurface();
  const fresh = new AbortController();
  try {
    assert.throws(() => back.show(show));
    back.ticket(uri, token, fresh.signal);
    back.show(show);
    const reopened = elements.at(-1).children[0];
    reopened.duration = 10;
    reopened.onloadedmetadata();
    assert.equal(reopened.paused, true);
    assert.equal(reopened.currentTime, 4);
    assert.equal(reopened.playbackRate, 1.5);
    assert.equal(reopened.getAttribute("src"), path);
  } finally {
    fresh.abort();
  }
  assert.equal(audio.getAttribute("src"), undefined);
  volume.value = "50";
  volume.oninput();
  assert.equal(audio.volume, 1);
  assert.throws(() => player.show(show));
});
