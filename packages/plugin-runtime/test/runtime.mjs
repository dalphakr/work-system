import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  inspectRuntime,
  PluginProcess,
  prepare,
} from "@work-system/plugin-runtime";
import { launchSandbox } from "../src/sandbox.ts";

function fixture(script) {
  return Object.entries({
    "plugin.json": JSON.stringify({
      name: "sample",
      version: "1",
      description: "Test",
      mcpServers: { sample: { command: "node", args: ["server.mjs"] } },
    }),
    "server.mjs": script,
  }).map(([path, text]) => ({ path, bytes: Buffer.from(text) }));
}
const options = {
  skip: process.platform !== "darwin" && !process.env.WORK_SYSTEM_PLUGIN_IMAGE,
};
async function rootFor(t) {
  const root = await mkdtemp(join(tmpdir(), "PA12 shared runtime "));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
test(
  "sandbox launcher keeps environment values out of arguments",
  options,
  async (t) => {
    const root = await rootFor(t);
    const secret =
      'synthetic value with spaces "$DOLLAR"\nand a trailing newline\n';
    const files = fixture(
      'import {createHash} from "node:crypto";process.stdout.write(createHash("sha256").update(process.env.CRM_TOKEN).digest("hex"));',
    );
    const box = await launchSandbox(prepare(files), root, null, {
      CRM_TOKEN: secret,
    });
    try {
      assert.ok(!box.proc.spawnargs.some((arg) => arg.includes(secret)));
      const ended = once(box.proc, "close");
      const chunks = [];
      for await (const chunk of box.proc.stdout) chunks.push(chunk);
      assert.equal((await ended)[0], 0);
      assert.equal(
        Buffer.concat(chunks).toString(),
        createHash("sha256").update(secret).digest("hex"),
      );
    } finally {
      await box.dispose();
    }
  },
);
test("server plugins cannot reach loopback services", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const root = await rootFor(t);
  const listener = createServer((socket) => socket.end()).listen(
    0,
    "127.0.0.1",
  );
  await once(listener, "listening");
  t.after(() => listener.close());
  const files = fixture(
    'import {connect} from "node:net";const s=connect({host:"127.0.0.1",port:Number(process.env.TARGET_PORT)});s.once("connect",()=>{process.stdout.write("connected");s.destroy()});s.once("error",(e)=>process.stdout.write(e.code));',
  );
  const reach = async (blockLocalNetwork) => {
    const box = await launchSandbox(
      prepare(files),
      root,
      null,
      { TARGET_PORT: String(listener.address().port) },
      { blockLocalNetwork },
    );
    try {
      const chunks = [];
      for await (const chunk of box.proc.stdout) chunks.push(chunk);
      return Buffer.concat(chunks).toString();
    } finally {
      await box.dispose();
    }
  };
  assert.equal(await reach(false), "connected");
  assert.equal(await reach(true), "EPERM");
});
test(
  "native Node package entry inspects, runs and closes in caller-selected roots",
  options,
  async (t) => {
    const root = await rootFor(t);
    const second = await rootFor(t);
    const files = fixture(`import {createInterface} from "node:readline";
import {existsSync,writeFileSync} from "node:fs";
import {join} from "node:path";
if (process.env.HOME !== process.env.WORK_SYSTEM_PLUGIN_DATA_DIR) throw Error("Invalid plugin home");
const saved = join(process.env.HOME,"saved");
for await(const line of createInterface({input:process.stdin})) {
 const {method,id,params}=JSON.parse(line);
 if(id===undefined) continue;
 let result;
 if(method==="initialize") result={protocolVersion:"2025-11-25",serverInfo:{name:"sample",version:"1"}};
 if(method==="tools/list") result={tools:[{name:"sample",inputSchema:{type:"object"}}]};
 if(method==="tools/call"){result={previous:existsSync(saved)}; writeFileSync(saved,"ok");}
 console.log(JSON.stringify({id,result,jsonrpc:"2.0"}));
}`);
    assert.throws(() => prepare([...files, files[0]]), {
      code: "invalid_plugin",
    });
    const bundle = prepare(files);
    const catalog = await inspectRuntime(bundle, { root });
    assert.equal(catalog.tools[0].name, "sample");
    assert.deepEqual(await readdir(root), []);
    const pluginId = randomUUID();
    for (const [dir, expected] of [
      [root, false],
      [root, true],
      [second, false],
    ]) {
      const child = await PluginProcess.open(bundle, { root: dir, pluginId });
      try {
        assert.deepEqual(
          await child.rpc("tools/call", { name: "sample", arguments: {} }),
          { previous: expected },
        );
      } finally {
        await child.close();
      }
      assert.deepEqual(await readdir(dir), ["data"]);
    }
    await assert.rejects(PluginProcess.open(bundle, { root: "relative" }), {
      code: "plugin_unavailable",
    });
  },
);
test(
  "a call ends only after the idle limit passes without progress",
  options,
  async (t) => {
    const root = await rootFor(t);
    // Each tool runs for 600 ms. The limit below is 300 ms without a response or progress.
    const files = fixture(`import {createInterface} from "node:readline";
const send=(m)=>console.log(JSON.stringify({jsonrpc:"2.0",...m}));
const wait=(ms)=>new Promise((r)=>setTimeout(r,ms));
const asked=new Map();
for await(const line of createInterface({input:process.stdin})) {
 const {method,id,params,result}=JSON.parse(line);
 if(method===undefined){asked.get(id)?.(result);continue;}
 if(id===undefined) continue;
 if(method==="initialize"){send({id,result:{protocolVersion:"2025-11-25",serverInfo:{name:"sample",version:"1"}}});continue;}
 const token=params._meta.progressToken;
 const name=params.name;
 (async()=>{
  if(name==="ask"){const answer=await new Promise((r)=>{asked.set("q"+id,r);send({id:"q"+id,method:"elicitation/create",params:{}});});send({id,result:{answer}});return;}
  for(let i=0;i<6;i++){
   await wait(100);
   if(name==="progress") send({method:"notifications/progress",params:{progressToken:token,progress:i}});
   if(name==="other") send({method:"notifications/progress",params:{progressToken:"other",progress:i}});
   if(name==="log") send({method:"notifications/message",params:{level:"info",data:i}});
  }
  send({id,result:{name,token}});
 })();
}`);
    const child = await PluginProcess.open(prepare(files), {
      root,
      onRequest: () =>
        new Promise((done) => setTimeout(() => done({ ok: true }), 600)),
    });
    t.after(() => child.close());
    const call = (name, meta) =>
      child.rpc(
        "tools/call",
        { name, arguments: {}, ...(meta && { _meta: meta }) },
        300,
      );
    assert.deepEqual(await call("progress"), {
      name: "progress",
      token: "work-system-2",
    });
    assert.deepEqual(await call("progress", { progressToken: 7, keep: true }), {
      name: "progress",
      token: 7,
    });
    // Waiting for the host, such as a member's input, does not count.
    assert.deepEqual(await call("ask"), { answer: { ok: true } });
    for (const name of ["other", "log"]) {
      const restarted = await PluginProcess.open(prepare(files), { root });
      await assert.rejects(
        restarted.rpc("tools/call", { name, arguments: {} }, 300),
        { code: "plugin_timeout" },
      );
      await restarted.close();
    }
  },
);
test(
  "a member's input goes to the one call that asked for it (07 PB-09)",
  options,
  async (t) => {
    const root = await rootFor(t);
    const files = fixture(`import {createInterface} from "node:readline";
const send=(m)=>console.log(JSON.stringify({jsonrpc:"2.0",...m}));
const asked=new Map();
let capabilities;
for await(const line of createInterface({input:process.stdin})) {
 const {method,id,params,result}=JSON.parse(line);
 if(method===undefined){asked.get(id)?.(result);continue;}
 if(id===undefined) continue;
 if(method==="initialize"){capabilities=params.capabilities;send({id,result:{protocolVersion:"2025-11-25",serverInfo:{name:"sample",version:"1"}}});continue;}
 if(params.name==="capabilities"){send({id,result:{capabilities}});continue;}
 (async()=>{
  const answer=await new Promise((r)=>{asked.set("q"+id,r);send({id:"q"+id,method:params.name==="extended"?"openai/elicitation/create":"elicitation/create",params:{message:"Pick a part",requestedSchema:{type:"object",properties:{part:{type:"string"}}}}});});
  send({id,result:{answer}});
 })();
}`);
    const child = await PluginProcess.open(prepare(files), { root });
    t.after(() => child.close());
    assert.deepEqual(
      await child.rpc("tools/call", { name: "capabilities", arguments: {} }),
      {
        capabilities: {
          elicitation: { form: {} },
          extensions: { "openai/elicitation": { form: {} } },
        },
      },
    );
    const asked = [];
    const answer = (method, params) => {
      asked.push({ method, params });
      // Longer than the call's limit: waiting for the member does not count (PX-05).
      return new Promise((done) =>
        setTimeout(
          () => done({ action: "accept", content: { part: "bolt" } }),
          600,
        ),
      );
    };
    const ask = (handler, name = "ask") =>
      child.rpc("tools/call", { name, arguments: {} }, 300, handler);
    assert.deepEqual(await ask(answer), {
      answer: { action: "accept", content: { part: "bolt" } },
    });
    assert.deepEqual(asked, [
      {
        method: "elicitation/create",
        params: {
          message: "Pick a part",
          requestedSchema: {
            type: "object",
            properties: { part: { type: "string" } },
          },
        },
      },
    ]);
    // A call with nowhere to show the form gets cancel.
    assert.deepEqual(await ask(), { answer: { action: "cancel" } });
    // Two calls that take input cannot tell whose request it is.
    assert.deepEqual(await Promise.all([ask(answer), ask(answer)]), [
      { answer: { action: "cancel" } },
      { answer: { action: "cancel" } },
    ]);
    assert.equal(asked.length, 1);
    assert.deepEqual(await ask(answer, "extended"), {
      answer: { action: "accept", content: { part: "bolt" } },
    });
    assert.equal(asked.at(-1).method, "elicitation/create");
    assert.deepEqual(await ask(undefined, "extended"), {
      answer: { action: "cancel" },
    });
  },
);
