import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  appendFile,
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import {
  pluginBridge,
  pluginBridgeResults,
} from "@work-system/protocol/plugins";
import { JSDOM } from "jsdom";

const git = promisify(execFile);
const crm = new URL("../examples/crm/", import.meta.url);
const fixture = new URL("../fixtures/crm-project/", import.meta.url);
const companyPath = "거래처/한빛.company";
const rootUri = `ws-file://PRA/${companyPath.split("/").map(encodeURIComponent).join("/")}`;
const profilePath = `${companyPath}/profile.json`;
const projectLocation = {
  type: "file",
  projectId: "0f0e5c3e-7d0b-4c0a-9a43-3f2a1c5b9d10",
  path: companyPath,
};

test("a copied CRM package keeps its stage tool and shows a logged contact in the open Company detail", {
  timeout: 15_000,
}, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "crm-package-"));
  const packagePath = join(directory, "plugins", "crm");
  const dataPath = join(directory, "data");
  await cp(crm, packagePath, { recursive: true });
  const manifest = JSON.parse(
    await readFile(join(packagePath, "plugin.json"), "utf8"),
  );
  const launch = JSON.parse(
    await readFile(join(packagePath, "mcp.json"), "utf8"),
  ).mcpServers.crm;
  const child = spawn(launch.command, launch.args, {
    cwd: join(packagePath, launch.cwd),
    env: { ...process.env, WORK_SYSTEM_PLUGIN_DATA_DIR: dataPath },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const closed = once(child, "close");
  const output = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  t.after(async () => {
    child.stdin.end();
    if (child.exitCode === null) child.kill();
    await closed;
    await rm(directory, { recursive: true, force: true });
  });
  let id = 0;
  // The host side of the CRM's file request. Local checks the folder for the running call.
  let activeCall;
  const hostRequests = [];
  async function answerHost(message) {
    hostRequests.push({ method: message.method, params: message.params });
    const denied = { error: { code: -32000, message: "Denied" } };
    const reply =
      message.method === "work-system/files/append" &&
      message.params.callId === activeCall?.callId
        ? await appendFile(
            join(activeCall.cwd, message.params.path),
            message.params.text,
          ).then(
            () => ({ result: {} }),
            () => denied,
          )
        : denied;
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: message.id, ...reply })}\n`,
    );
  }
  async function request(method, params = {}) {
    const sequence = ++id;
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: sequence, method, params })}\n`,
    );
    let message = JSON.parse((await output.next()).value);
    while (message.method) {
      await answerHost(message);
      message = JSON.parse((await output.next()).value);
    }
    assert.equal(message.id, sequence);
    assert.equal(message.error, undefined, JSON.stringify(message.error));
    return message.result;
  }
  const session = await request("initialize", {
    protocolVersion: "2025-11-25",
  });
  assert.equal(session.serverInfo.name, manifest.name);
  assert.equal(
    session.capabilities.extensions["openai/mentions"].searchTool,
    "mention_search",
  );
  const { tools } = await request("tools/list");
  const companyType = manifest.extensions["work-system"].fileTypes[0];
  assert.deepEqual(companyType.required, ["profile.json", "entity.json"]);
  assert.deepEqual(
    (await readdir(join(packagePath, companyType.template))).sort(),
    ["entity.json", "notes.md", "profile.json"],
  );
  const extension = `.${companyType.extension}`;
  const fileTools = tools.filter((item) =>
    item._meta?.["openai/ui"]?.entrypoints.some(
      (entry) => entry.type === "file" && entry.extensions.includes(extension),
    ),
  );
  assert.deepEqual(
    fileTools.map((item) => item.name),
    ["open_company"],
  );
  assert.deepEqual(
    tools.find((item) => item.name === "preview_company")._meta[
      "work-system/ui"
    ].entrypoints,
    [{ type: "preview", extensions: [extension] }],
  );
  const views = [
    ["open_workspace", {}, "workspace"],
    [
      "open_company",
      { file: { name: "한빛.company", resourceUri: rootUri } },
      "file",
    ],
    [
      "preview_company",
      { file: { name: "한빛.company", resourceUri: rootUri } },
      "preview",
    ],
  ];
  for (const [name, args, surface] of views) {
    const tool = tools.find((item) => item.name === name);
    const opened = await request("tools/call", { name, arguments: args });
    assert.equal(opened.isError, undefined);
    const { contents } = await request("resources/read", {
      uri: tool._meta.ui.resourceUri,
    });
    assert.equal(contents[0].mimeType, "text/html;profile=mcp-app");
    assert.ok(contents[0].text.includes(`data-surface="${surface}"`));
    assert.ok(contents[0].text.includes("ui/initialize"));
  }

  const company = JSON.parse(
    await readFile(new URL(profilePath, fixture), "utf8"),
  );
  const search = tools.find((tool) => tool.name === "search_companies");
  assert.equal(search.annotations.readOnlyHint, true);
  const found = await request("tools/call", {
    name: "search_companies",
    arguments: {
      query: "한빛",
      companies: [{ ...company, resourceUri: rootUri }],
    },
  });
  assert.deepEqual(found.structuredContent.companies, [
    { name: "한빛", status: "Lead", owner: "Jinsu Choi", resourceUri: rootUri },
  ]);
  const picker = await request("tools/call", {
    name: "mention_search",
    arguments: { query: "pipeline" },
  });
  assert.equal(picker.structuredContent.items[0].uri, "plugin://crm/pipeline");
  const searchTool =
    session.capabilities.extensions["openai/mentions"].searchTool;
  const mention = (args, files) =>
    request("tools/call", {
      name: searchTool,
      arguments: args,
      ...(files !== undefined && {
        _meta: { "work-system/mentionFiles": files },
      }),
    });
  const authorized = { name: "한빛.company", resourceUri: rootUri };
  const item = {
    type: "resource_link",
    name: "한빛",
    uri: "plugin://crm/company/" + encodeURIComponent(rootUri),
  };
  assert.deepEqual(
    (await mention({ query: "한빛" }, [authorized])).structuredContent.items,
    [item],
  );
  const legacy = {
    query: "한빛",
    companies: [{ name: "한빛", resourceUri: rootUri }],
  };
  assert.deepEqual((await mention(legacy)).structuredContent.items, [item]);
  assert.deepEqual((await mention(legacy, [])).structuredContent.items, []);
  const args = { resourceUri: rootUri, status: "Active" };
  const denied = await request("tools/call", {
    name: "set_stage",
    arguments: args,
  });
  assert.equal(denied.isError, true);
  const stage = await request("tools/call", {
    name: "set_stage",
    arguments: args,
    _meta: { "work-system/caller": { id: "member-a", name: "Member A" } },
  });
  assert.equal(stage.structuredContent.status, "Active");
  const [record] = await readdir(dataPath);
  assert.equal(
    JSON.parse(await readFile(join(dataPath, record), "utf8")).callerId,
    "member-a",
  );
  const log = tools.find((tool) => tool.name === "log_activity");
  assert.equal(log.title, "Log activity");
  assert.equal(log.annotations.readOnlyHint, false);
  assert.deepEqual(log._meta.ui.visibility, ["model"]);
  assert.equal(
    tools.some((tool) => tool.name === "list_activity"),
    false,
  );
  const project = join(directory, "project");
  await cp(fixture, project, { recursive: true });
  const caller = { id: "member-a", name: "Member A", agent: "CRM assistant" };
  const run = {
    projectId: projectLocation.projectId,
    cwd: project,
    callId: "c0b5d5d8-0d3c-4a1c-9d8e-5f0d1f9b2a11",
  };
  activeCall = run;
  const call = (args, meta = {}) =>
    request("tools/call", {
      name: log.name,
      arguments: args,
      _meta: {
        "work-system/caller": caller,
        "work-system/run": run,
        ...meta,
      },
    });
  const note = "Discussed the renewal with Han Lee.";
  const { contents } = await request("resources/read", {
    uri: "ui://crm/company",
  });
  const guest = openUi(contents[0].text, "file", project, {
    writable: false,
    source: "remote",
  });
  t.after(guest.close);
  await waitFor(() =>
    guest.requests.some((m) => m.method === "ui/notifications/initialized"),
  );
  guest.deliver({
    method: "ui/notifications/tool-input",
    params: {
      arguments: { file: { name: "한빛.company", resourceUri: rootUri } },
    },
  });
  await waitFor(() => guest.app.textContent.includes("No activity yet."));
  assert.equal(
    (
      await request("tools/call", {
        name: log.name,
        arguments: { resourceUri: rootUri, note },
      })
    ).isError,
    true,
  );
  assert.equal(
    (await call({ resourceUri: rootUri, note: "  " })).isError,
    true,
  );
  for (const [args, meta] of [
    [{ resourceUri: `${rootUri}?ref=pinned`, note }],
    [{ resourceUri: rootUri, note }, { "work-system/run": undefined }],
    [
      { resourceUri: rootUri, note },
      {
        "work-system/run": {
          ...run,
          callId: "0b6c1f43-8f2d-4c55-a8e4-0e3e1d2a9f10",
        },
      },
    ],
    [{ resourceUri: "ws-file://PRA/%2E%2E%2Foutside.company", note }],
    [{ resourceUri: "ws-file://PRA/거래처/missing.company", note }],
  ])
    assert.equal((await call(args, meta)).isError, true, args.resourceUri);
  assert.deepEqual(
    hostRequests.map((r) => r.params.path),
    [
      "거래처/한빛.company/activity.jsonl",
      "거래처/missing.company/activity.jsonl",
    ],
  );
  const recorded = await call({ resourceUri: rootUri, note });
  assert.deepEqual(recorded.structuredContent.activity.caller, caller);
  const lines = (
    await readFile(join(project, companyPath, "activity.jsonl"), "utf8")
  )
    .trim()
    .split("\n");
  assert.deepEqual(
    lines.map((line) => JSON.parse(line)),
    [recorded.structuredContent.activity],
  );
  await waitFor(
    () => guest.app.textContent.includes(note),
    () => guest.app.textContent,
    750,
  );
  assert.match(
    guest.app.textContent,
    /Activity.*Discussed the renewal with Han Lee\..*Member A · CRM assistant/s,
  );
  assert.equal(
    guest.requests.filter(
      (m) => m.method === "tools/call" && m.params.name === log.name,
    ).length,
    0,
  );
});

class Element {
  children = [];
  dataset = {};
  handlers = {};
  style = { setProperty() {} };
  value = "";
  text = "";

  get textContent() {
    return this.text + this.children.map((child) => child.textContent).join("");
  }

  set textContent(text) {
    this.text = String(text);
    this.children = [];
  }

  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.text = "";
    this.children = children;
  }
  getElementById(id) {
    return this.find((element) => element.id === id);
  }
  setAttribute(key, value) {
    this[key] = value;
  }
  addEventListener(event, handle) {
    this.handlers[event] = handle;
  }
  querySelectorAll(selector) {
    assert.equal(selector, "[data-anchor]");
    return [
      ...(this.dataset.anchor ? [this] : []),
      ...this.children.flatMap((child) => child.querySelectorAll(selector)),
    ];
  }
  querySelector(selector) {
    assert.equal(selector, "input,select,textarea");
    return this.find((element) => element.id?.startsWith("field-"));
  }
  contains(element) {
    return Boolean(this.find((item) => item === element));
  }
  getBoundingClientRect() {
    return { left: 10, top: 20, width: 80, height: 30 };
  }
  focus() {
    this.focused = true;
  }
  scrollIntoView() {
    this.scrolled = true;
  }
  addEventInput(value) {
    this.value = value;
    this.handlers.input();
  }
  find(predicate) {
    if (predicate(this)) return this;
    for (const child of this.children) {
      const found = child.find(predicate);
      if (found) return found;
    }
  }
}

async function waitFor(check, diagnosis = () => "", limit = 100) {
  for (let attempts = 0; attempts < limit; attempts++) {
    if (await check()) return;
    await pause(10);
  }
  assert.fail(`The mock host did not reach the expected state. ${diagnosis()}`);
}

function openUi(
  html,
  surface,
  directory,
  {
    writable,
    source,
    afterListing,
    beforeWrite,
    beforeRead,
    canComment = false,
    commentHost,
  },
) {
  const origin = "https://host.example.test";
  const app = new Element();
  app.id = "app";
  const requests = [];
  let receive;
  const timers = new Set();
  const etag = (text) => createHash("sha256").update(text).digest("hex");
  const parent = {
    postMessage(message) {
      requests.push(message);
      if (!Object.hasOwn(message, "id")) return;
      void dispatch(message).then(
        (result) => deliver({ id: message.id, result }),
        (error) =>
          deliver({
            id: message.id,
            error: {
              message: error.message,
              ...(error.data && { data: error.data }),
            },
          }),
      );
    },
  };
  function deliver(message) {
    receive({ source: parent, origin, data: { jsonrpc: "2.0", ...message } });
  }
  async function dispatch({ method, params }) {
    if (commentHost && method.startsWith("work-system/comments.")) {
      const input = pluginBridge[method].parse(params);
      return pluginBridgeResults[method].parse(
        await commentHost(method, input),
      );
    }
    switch (method) {
      case "ui/initialize":
        return {
          hostContext: {
            "work-system/context": { file: { writable, canComment } },
            "openai/deepLink": "/pipeline",
          },
        };
      case "work-system/command":
        assert.equal(params.name, "customFile.list");
        assert.deepEqual(JSON.parse(JSON.stringify(params.input)), {
          extension: "company",
          kind: "folder",
        });
        return {
          items: [
            {
              name: "한빛.company",
              resourceUri: rootUri,
              projectIdentifier: "PRA",
              projectId: projectLocation.projectId,
              kind: "folder",
              path: "거래처/한빛.company",
              modifiedAt: "2026-11-27T03:00:00.000Z",
              source,
              location: { ...projectLocation, source },
            },
          ],
        };
      case "resources/read": {
        await beforeRead?.();
        if (params.uri === rootUri) {
          const entries = [];
          for (const path of await readdir(join(directory, companyPath))) {
            const bytes = await readFile(join(directory, companyPath, path));
            entries.push({
              path,
              uri: `${rootUri}/${path}`,
              etag: etag(bytes),
            });
          }
          if (afterListing) {
            await afterListing();
            afterListing = undefined;
          }
          return {
            contents: [{ uri: rootUri, text: JSON.stringify(entries) }],
          };
        }
        const path = ["profile.json", "notes.md", "activity.jsonl"].find(
          (name) => params.uri === `${rootUri}/${name}`,
        );
        assert.ok(path);
        const text = await readFile(join(directory, companyPath, path), "utf8");
        return {
          contents: [
            { uri: params.uri, text, _meta: { etag: etag(text), revision: 0 } },
          ],
        };
      }
      case "openai/resources/write":
      case "work-system/resources/writeBatch": {
        assert.equal(writable, true);
        const operations =
          method === "openai/resources/write" ? [params] : params.operations;
        await beforeWrite?.(operations);
        const targets = [];
        for (const operation of operations) {
          const name = ["profile.json", "notes.md"].find(
            (name) => operation.uri === rootUri + "/" + name,
          );
          assert.ok(name);
          const target = join(directory, companyPath, name);
          assert.equal(operation.ifMatch, etag(await readFile(target)));
          targets.push({ operation, target });
        }
        const items = [];
        for (const { operation, target } of targets) {
          await writeFile(target, operation.text);
          items.push({
            uri: operation.uri,
            etag: etag(operation.text),
            revision: 1,
          });
        }
        return method === "openai/resources/write" ? items[0] : { items };
      }
      case "work-system/comments.list":
        return { comments: [] };
      case "work-system/comments.setOutdated":
      case "resources/subscribe":
      case "ui/update-model-context":
      case "work-system/editing":
        return {};
      default:
        assert.fail(`Unexpected bridge method: ${method}`);
    }
  }
  const scripts = JSDOM.fragment(html).querySelectorAll("script");
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].hasAttribute("src"), false);
  runInNewContext(
    scripts[0].textContent,
    {
      URL,
      window: {
        parent,
        addEventListener: (_, listen) => {
          receive = listen;
        },
      },
      document: {
        body: { dataset: { surface } },
        documentElement: new Element(),
        querySelectorAll: (selector) => app.querySelectorAll(selector),
        createElement: () => new Element(),
        getElementById: (id) => app.getElementById(id),
      },
      setTimeout(callback, time) {
        const timer = setTimeout(callback, time);
        timers.add(timer);
        return timer;
      },
      clearTimeout(timer) {
        clearTimeout(timer);
        timers.delete(timer);
      },
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      structuredClone,
    },
    { filename: "crm-iframe.js" },
  );
  return {
    app,
    requests,
    deliver,
    close: () => {
      for (const timer of timers) clearTimeout(timer);
    },
  };
}

async function crmMarkup() {
  const [html, css, bridge, script] = await Promise.all(
    ["ui/index.html", "ui/style.css", "ui/bridge.js", "ui/app.js"].map((name) =>
      readFile(new URL(name, crm), "utf8"),
    ),
  );
  return html
    .replace("/* CRM_CSS */", () => css)
    .replace("/* CRM_SCRIPT */", () => `${bridge}\n${script}`);
}

async function openGuest(t, surface, directory, options) {
  const markup = await crmMarkup();
  const view = openUi(
    markup.replace("CRM_SURFACE", surface),
    surface,
    directory,
    options,
  );
  t.after(view.close);
  await waitFor(() =>
    view.requests.some(
      ({ method }) => method === "ui/notifications/initialized",
    ),
  );
  if (surface === "file" || surface === "preview") {
    view.deliver({
      method: "ui/notifications/tool-input",
      params: {
        arguments: { file: { name: "한빛.company", resourceUri: rootUri } },
      },
    });
  }
  return view;
}

test("the saved form sends clean before refresh, even when subsequent reads are denied", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "crm-confirmed-form-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await cp(new URL("templates/company/", crm), join(directory, companyPath), {
    recursive: true,
  });
  let disabled = false;
  const view = await openGuest(t, "file", directory, {
    writable: true,
    source: "local",
    beforeWrite() {
      disabled = true;
    },
    beforeRead() {
      if (disabled) throw new Error("App disabled");
    },
  });
  await waitFor(() => view.app.getElementById("field-owner"));
  view.app.getElementById("field-owner").addEventInput("Member B");
  view.app.getElementById("field-notes").addEventInput("Saved notes");
  view.app.getElementById("save").handlers.click();
  await waitFor(() => view.app.textContent.includes("App disabled"));
  const requests = view.requests.map((r) =>
    r.method === "work-system/editing" ? "dirty=" + r.params.dirty : r.method,
  );
  const written = requests.indexOf("work-system/resources/writeBatch");
  const clean = requests.indexOf("dirty=false");
  assert.ok(
    written >= 0 &&
      clean > written &&
      requests.indexOf("resources/read", written + 1) > clean,
  );
  assert.equal(
    JSON.parse(await readFile(join(directory, profilePath), "utf8")).owner,
    "Member B",
  );
  assert.equal(
    await readFile(join(directory, companyPath, "notes.md"), "utf8"),
    "Saved notes",
  );
});

test("a stale write receipt and a failed retry preserve the later CRM draft", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "crm-late-form-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await cp(new URL("templates/company/", crm), join(directory, companyPath), {
    recursive: true,
  });
  const pending = Promise.withResolvers();
  let writes = 0;
  const view = await openGuest(t, "file", directory, {
    writable: true,
    source: "local",
    async beforeWrite() {
      writes++;
      if (writes === 1) await pending.promise;
      if (writes === 2) throw new Error("Save failed");
    },
  });
  const field = (id) => view.app.getElementById("field-" + id);
  const clean = () =>
    view.requests.filter(
      (r) => r.method === "work-system/editing" && !r.params.dirty,
    );
  await waitFor(() => field("owner"));
  field("owner").addEventInput("First");
  const oldForm = view.app.getElementById("company-form");
  view.app.getElementById("save").handlers.click();
  await waitFor(() => writes === 1);
  view.deliver({
    method: "ui/notifications/host-context-changed",
    params: { theme: "dark" },
  });
  field("owner").addEventInput("Second");
  field("notes").addEventInput("Later notes");
  pending.resolve();
  await waitFor(() => oldForm.disabled === false);
  assert.equal(
    JSON.parse(await readFile(join(directory, profilePath), "utf8")).owner,
    "First",
  );
  assert.equal(field("owner").value, "Second");
  assert.equal(field("notes").value, "Later notes");
  assert.equal(clean().length, 0);
  view.app.getElementById("save").handlers.click();
  await waitFor(() => view.app.textContent.includes("Save failed"));
  assert.equal(clean().length, 0);
  assert.equal(field("owner").value, "Second");
  assert.equal(field("notes").value, "Later notes");
  view.app.getElementById("save").handlers.click();
  await waitFor(() =>
    view.app.textContent.includes("Changes saved to this checkout."),
  );
  assert.equal(clean().length, 1);
  assert.equal(
    JSON.parse(await readFile(join(directory, profilePath), "utf8")).owner,
    "Second",
  );
  assert.equal(
    await readFile(join(directory, companyPath, "notes.md"), "utf8"),
    "Later notes",
  );
});

test("the CRM template saves in the selected checkout and Pipeline opens on its host route", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "crm-host-fixture-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const remote = join(temporary, "default-branch");
  const local = join(temporary, "local");
  await cp(new URL("templates/company/", crm), join(remote, companyPath), {
    recursive: true,
  });
  const gitIn = async (cwd, ...args) =>
    (
      await git("git", ["-c", "core.quotepath=false", "-C", cwd, ...args])
    ).stdout.trimEnd();
  await gitIn(remote, "init", "--initial-branch=main");

  const author = await openGuest(t, "file", remote, {
    writable: true,
    source: "local",
    async afterListing() {
      // Another writer changes the profile between listing and reading it.
      const path = join(remote, profilePath);
      const profile = JSON.parse(await readFile(path, "utf8"));
      await writeFile(path, JSON.stringify({ ...profile, region: "Seoul" }));
    },
  });
  await waitFor(() => author.app.getElementById("field-owner"));
  author.app.getElementById("field-owner").addEventInput("Jinsu Choi");
  author.app.getElementById("save").handlers.click();
  await waitFor(
    () => author.app.textContent.includes("Changes saved to this checkout."),
    () => author.app.textContent,
  );
  const baseProfile = JSON.parse(
    await readFile(join(remote, profilePath), "utf8"),
  );
  assert.deepEqual(
    [baseProfile.status, baseProfile.owner, baseProfile.region],
    ["Lead", "Jinsu Choi", "Seoul"],
  );

  await gitIn(remote, "add", ".");
  await gitIn(
    remote,
    "-c",
    "user.name=CRM fixture",
    "-c",
    "user.email=crm@example.test",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-m",
    "fixture",
  );
  await gitIn(temporary, "clone", "--local", remote, local);
  await gitIn(local, "switch", "-c", "pra-002");

  const detail = await openGuest(t, "file", local, {
    writable: true,
    source: "local",
  });
  await waitFor(
    () => detail.app.getElementById("field-status"),
    () => `${detail.app.textContent} ${JSON.stringify(detail.requests)}`,
  );
  detail.app.getElementById("field-status").addEventInput("Active");
  assert.equal(detail.app.getElementById("save").disabled, false);
  await detail.app.getElementById("save").handlers.click();
  await waitFor(() =>
    detail.app.textContent.includes("Changes saved to this checkout."),
  );
  assert.equal(
    JSON.parse(await readFile(join(local, profilePath), "utf8")).status,
    "Active",
  );
  assert.equal(
    JSON.parse(await readFile(join(remote, profilePath), "utf8")).status,
    "Lead",
  );

  assert.equal(await gitIn(local, "diff", "--name-only"), profilePath);
  assert.equal(await gitIn(remote, "status", "--porcelain"), "");

  const preview = await openGuest(t, "preview", local, {
    writable: true,
    source: "local",
  });
  await waitFor(() => preview.app.textContent.includes("한빛Active"));
  assert.equal(preview.app.getElementById("save"), undefined);
  assert.ok(
    preview.requests.every(({ method }) => method !== "openai/resources/write"),
  );

  const pipeline = await openGuest(t, "workspace", remote, {
    writable: false,
    source: "remote",
  });
  await waitFor(() => pipeline.app.textContent.includes("Lead1한빛"));
  const column = pipeline.app.find(
    (element) =>
      element.className === "column" && element.textContent.startsWith("Lead1"),
  );
  assert.ok(column?.textContent.includes("한빛Jinsu Choi거래처/한빛.company"));
  const company = column.find((element) => element.className === "company");
  const location = { ...projectLocation, source: "remote" };
  assert.deepEqual(JSON.parse(company["data-work-system-location"]), location);
  company.handlers.click({ detail: 1, metaKey: false, ctrlKey: false });
  await waitFor(() =>
    pipeline.requests.some(({ method }) => method === "work-system/open"),
  );
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        pipeline.requests.find(({ method }) => method === "work-system/open")
          .params,
      ),
    ),
    { target: location, element: "fileRow", gesture: "click" },
  );
  pipeline.deliver({
    method: "ui/notifications/host-context-changed",
    params: { "openai/deepLink": "/" },
  });
  await waitFor(() =>
    pipeline.app.find((element) => element["aria-label"] === "Companies"),
  );
  assert.equal(
    pipeline.app.find((element) => element.className === "board"),
    undefined,
  );
  assert.ok(
    pipeline.requests.some(({ method }) => method === "work-system/command"),
  );
});

test("a Company this device can't read keeps its row and opens the host File", async (t) => {
  const folderRequired = Object.assign(
    new Error("Link a local folder to open this file."),
    { data: { code: "local_folder_required" } },
  );
  const pipeline = await openGuest(t, "workspace", fileURLToPath(fixture), {
    writable: false,
    source: "remote",
    beforeRead() {
      throw folderRequired;
    },
  });
  await waitFor(
    () =>
      pipeline.app.find((element) => element["aria-label"] === "Unavailable"),
    () => pipeline.app.textContent,
  );
  const column = pipeline.app.find(
    (element) => element["aria-label"] === "Unavailable",
  );
  assert.equal(
    column.textContent,
    "Unavailable1한빛Link a local folder거래처/한빛.company",
  );
  assert.ok(!pipeline.app.textContent.includes("could not be opened"));
  const location = { ...projectLocation, source: "remote" };
  column
    .find((element) => element.className === "company")
    .handlers.click({ detail: 0, metaKey: false, ctrlKey: false });
  await waitFor(() =>
    pipeline.requests.some(({ method }) => method === "work-system/open"),
  );
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        pipeline.requests.find(({ method }) => method === "work-system/open")
          .params,
      ),
    ),
    { target: location, element: "fileRow", gesture: "keyboard" },
  );

  pipeline.deliver({
    method: "ui/notifications/host-context-changed",
    params: { "openai/deepLink": "/" },
  });
  await waitFor(() =>
    pipeline.app.find((element) => element["aria-label"] === "Companies"),
  );
  const row = pipeline.app
    .find((element) => element["aria-label"] === "Companies")
    .find((element) => element.className === "row-link");
  assert.equal(row.textContent, "한빛");
  assert.deepEqual(JSON.parse(row["data-work-system-location"]), location);
  assert.ok(pipeline.app.textContent.includes("Link a local folder"));
  assert.ok(!pipeline.app.textContent.includes("could not be opened"));

  const broken = await openGuest(t, "workspace", fileURLToPath(fixture), {
    writable: false,
    source: "remote",
    beforeRead() {
      throw new Error("The plugin is unavailable.");
    },
  });
  await waitFor(
    () => broken.app.textContent.includes("could not be opened"),
    () => broken.app.textContent,
  );
  assert.ok(
    broken.app
      .find((element) => element["aria-label"] === "Unavailable")
      ?.textContent.includes("한빛Can't open"),
  );
});

test("a CRM owner quote and its reply use one host thread for pointer and keyboard activation", async (t) => {
  const body = "계약 갱신일 확인 필요";
  const anchor = {
    plugin: "crm",
    data: { field: "owner" },
    label: "Owner · Jinsu Choi",
  };
  const threadId = "e830401a-90e1-4ed5-9171-c1458f66fe01";
  let thread;
  const opened = [];
  async function commentHost(method, params) {
    switch (method) {
      case "work-system/comments.create":
        assert.deepEqual(params, { body, anchor, isPrivate: false });
        thread = {
          ...params,
          id: threadId,
          authorId: "anna",
          createdAt: "2026-11-28T00:00:00Z",
          firstLine: body,
          replyCount: 0,
          viaPlugin: "crm",
        };
        return thread;
      case "work-system/comments.list":
        return { comments: thread ? [thread] : [] };
      case "work-system/comments.setOutdated":
        assert.deepEqual(params.threadIds, []);
        return {};
      case "work-system/comments.open":
        opened.push(params);
        return {};
      default:
        assert.fail(method);
    }
  }
  const directory = fileURLToPath(fixture);
  const view = await openGuest(t, "file", directory, {
    writable: true,
    canComment: true,
    commentHost,
  });
  const ownerButton = () =>
    view.app.find((el) => el["aria-label"] === "Comment on owner");
  await waitFor(ownerButton);
  ownerButton().handlers.click();
  view.app.find((el) => el["aria-label"] === "Comment").value = body;
  await view.app
    .find((el) => el.textContent === "Add comment")
    .handlers.click();
  const threadButton = () =>
    view.app.find(
      (el) => el.dataset.workSystemCommentIds === JSON.stringify([threadId]),
    );
  await waitFor(threadButton, () => view.app.textContent);
  assert.equal(threadButton().textContent, body);
  thread = { ...thread, replyCount: 1 };
  view.deliver({ method: "work-system/notifications/comments-changed" });
  await waitFor(() => view.app.textContent.includes("1 reply"));
  threadButton().handlers.click({ detail: 1, clientX: 19, clientY: 29 });
  threadButton().handlers.click({ detail: 0, clientX: 0, clientY: 0 });
  assert.deepEqual(opened, [
    { threadIds: [threadId], gesture: "click", x: 19, y: 29 },
    { threadIds: [threadId], gesture: "keyboard", x: 50, y: 35 },
  ]);
  view.deliver({
    method: "work-system/notifications/anchor-selected",
    params: { threadId, anchor },
  });
  const owner = view.app.find((el) => el.dataset.anchor === "owner");
  assert.equal(owner.dataset.selected, "true");
  assert.equal(owner.scrolled, true);
  assert.equal(view.app.getElementById("field-owner").focused, true);
  view.deliver({
    method: "ui/notifications/host-context-changed",
    params: {
      "work-system/context": { file: { writable: false, canComment: false } },
    },
  });
  assert.equal(ownerButton(), undefined);
  await waitFor(threadButton);

  const preview = await openGuest(t, "preview", directory, {
    writable: false,
    commentHost,
  });
  await waitFor(() => preview.app.textContent.includes("Jinsu Choi"));
  preview.deliver({ method: "work-system/notifications/comments-changed" });
  assert.equal(
    preview.requests.some(({ method }) =>
      method.startsWith("work-system/comments."),
    ),
    false,
  );
});

test("a removed CRM owner is Outdated only in that checkout until restored", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "crm-owner-outdated-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const a = join(temporary, "A"),
    b = join(temporary, "B");
  const runGit = async (dir, ...args) =>
    (await git("git", ["-C", dir, ...args])).stdout;
  await cp(fixture, a, { recursive: true });
  await runGit(a, "init", "-b", "main");

  const id = "84ebbe86-eda5-44b6-ad04-8bd10b45e22d";
  const anchor = {
    plugin: "crm",
    data: { field: "owner" },
    label: "Owner · Jinsu Choi",
  };
  const body = "계약 갱신일 확인 필요";
  const row = {
    id,
    anchor,
    authorId: "B",
    firstLine: body,
    body,
    isPrivate: false,
    replyCount: 1,
    viaPlugin: "crm",
    createdAt: "2026-11-28T00:00:00Z",
  };
  let rows = [row];
  let failAuthorList = false;
  async function checkout(dir) {
    const reports = [];
    const view = await openGuest(t, "file", dir, {
      writable: true,
      canComment: true,
      async commentHost(method, params) {
        if (method === "work-system/comments.list") {
          if (dir === a && failAuthorList) throw new Error("List unavailable");
          return { comments: rows };
        }
        assert.equal(method, "work-system/comments.setOutdated");
        reports.push(params.threadIds);
        return {};
      },
    });
    await waitFor(
      () => reports.length,
      () => view.app.textContent,
    );
    return {
      view,
      reports,
      quote: () =>
        view.deliver({
          method: "work-system/notifications/anchor-selected",
          params: { threadId: id, anchor },
        }),
    };
  }
  const author = await checkout(a);
  const field = (v) => v.app.getElementById("field-owner");
  const action = (v, text) =>
    v.app.find((el) => el.text === text).handlers.click();
  async function saved(view) {
    view.app.getElementById("save").handlers.click();
    await waitFor(
      () => view.app.textContent.includes("Changes saved to this checkout."),
      () => view.app.textContent,
    );
  }
  // Use a real CRM save as the baseline for both checkouts.
  await action(author.view, "Remove owner");
  await saved(author.view);
  await action(author.view, "Add owner");
  field(author.view).addEventInput("Jinsu Choi");
  await saved(author.view);
  await waitFor(() => author.reports.at(-1)?.length === 0);
  await runGit(a, "add", ".");
  await runGit(
    a,
    "-c",
    "user.name=A",
    "-c",
    "user.email=a@example.test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "Initial Company",
  );
  await runGit(temporary, "clone", "--local", a, b);
  assert.equal(
    await readFile(join(b, profilePath), "utf8"),
    await readFile(join(a, profilePath), "utf8"),
  );
  const member = await checkout(b);
  assert.deepEqual(author.reports.at(-1), []);
  assert.deepEqual(member.reports.at(-1), []);
  const original = await readFile(join(a, profilePath), "utf8");
  await action(author.view, "Remove owner");
  await saved(author.view);
  await waitFor(() => author.reports.at(-1)?.includes(id));
  assert.deepEqual(author.reports.at(-1), [id]);
  const confirmed = author.reports.length;
  failAuthorList = true;
  author.view.deliver({ method: "work-system/notifications/comments-changed" });
  await waitFor(() => author.view.app.textContent.includes("List unavailable"));
  assert.equal(author.reports.length, confirmed);
  assert.deepEqual(author.reports.at(-1), [id]);
  failAuthorList = false;
  author.view.deliver({ method: "work-system/notifications/comments-changed" });
  await waitFor(() => author.reports.length > confirmed);
  assert.deepEqual(author.reports.slice(confirmed), [[id]]);
  assert.equal(
    Object.hasOwn(
      JSON.parse(await readFile(join(a, profilePath), "utf8")),
      "owner",
    ),
    false,
  );
  const beforeQuote = await runGit(a, "diff");
  assert.notEqual(beforeQuote, "");
  assert.equal(
    await runGit(a, "diff", "--name-only", "--", ":!" + profilePath),
    "",
  );
  author.quote();
  assert.equal(field(author.view), undefined);
  assert.equal(
    author.view.app.find((el) => el.scrolled || el.focused),
    undefined,
  );
  member.quote();
  assert.deepEqual(member.reports.at(-1), []);
  assert.equal(field(member.view).focused, true);
  assert.equal(
    member.view.app.find((el) => el.dataset.anchor === "owner").scrolled,
    true,
  );
  assert.equal(await runGit(a, "diff"), beforeQuote);
  assert.equal(await runGit(b, "status", "--porcelain"), "");

  await action(author.view, "Add owner");
  field(author.view).addEventInput("Jinsu Choi");
  await saved(author.view);
  await waitFor(() => author.reports.at(-1)?.length === 0);
  assert.deepEqual(
    JSON.parse(await readFile(join(a, profilePath), "utf8")),
    JSON.parse(original),
  );
  const restoredDiff = await runGit(a, "diff");
  author.quote();
  assert.equal(field(author.view).focused, true);
  assert.equal(
    author.view.app.find((el) => el.dataset.anchor === "owner").scrolled,
    true,
  );
  assert.equal(await runGit(a, "diff"), restoredDiff);

  assert.equal(restoredDiff, "");
  rows = [];
  for (const { view, reports, quote } of [author, member]) {
    const previous = reports.length;
    view.deliver({ method: "work-system/notifications/comments-changed" });
    await waitFor(() => reports.length > previous);
    assert.deepEqual(reports.at(-1), []);
    quote();
    assert.equal(
      view.app.find((el) => el.dataset.selected === "true"),
      undefined,
    );
  }
  for (const dir of [a, b])
    assert.equal(await runGit(dir, "status", "--porcelain"), "");
});
