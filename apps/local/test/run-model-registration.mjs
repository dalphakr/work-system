import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ModelBindings } from "../src/agent-model-bindings.ts";
import { agentRegistrations, registeredAgentName } from "../src/agent-registrations.ts";

test("two registrations offering the same model preserve explicit choices and account scope", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE agent_registrations(id INTEGER PRIMARY KEY,data TEXT NOT NULL)");
  const bindings = new ModelBindings(db);
  const scope = {expectedMemberId:"member",expectedWorkspaceId:"workspace"};
  const base={...scope,harness:"codex",connectionId:"device",modelIds:["same"],expectedAccountEmail:"qa@example.test"};
  const catalog=[randomUUID(), randomUUID()].map((id,i)=>({
    id,ownerId:"member",provider:"chatgpt",method:"subscription",scope:"personal",
    models:[{modelId:"same",alias:"Profile "+i,enabled:true}], defaultModelId:"same",
    baseUrl:null,keyLast4:"",monthlyLimit:null,workspaceDefault:false,status:"ready",
  }));
  const bind=p=>bindings.bind(p,"member",()=>"device",async()=>({state:"ready",account:{email:base.expectedAccountEmail},models:[{model:"same"}]}),async(name)=>{
    assert.equal(name,"aiModel.list");return {models:catalog,default:null};
  });
  const command=(name,input={})=>agentRegistrations(db,"local.agent.registrations."+name,{...scope,...input},()=>"device");
  for (const row of catalog) {
    await bind({...base,aiModelId:row.id});
    await bind({...base,aiModelId:row.id});
    command("add",{agent:{harness:"codex",connectionId:"device",model:"same",aiModelId:row.id,prefix:"Agent",alias:row.models[0].alias,efforts:[]}});
  }
  assert.equal(command("get").agents.length,2);
  // A post keeps "{Prefix} {alias}" of the registration the run used (04 1-6).
  const run={harness:"codex",connectionId:"device",model:"same"};
  assert.equal(registeredAgentName(db,{...run,aiModelId:catalog[1].id}),"Agent Profile 1");
  assert.equal(registeredAgentName(db,run),"Agent Profile 0");
  assert.equal(registeredAgentName(db,{...run,aiModelId:randomUUID()}),"Codex");
  assert.equal(registeredAgentName(db,{...run,harness:"claude"}),"Claude Code");
  command("select",{connectionId:"device",model:"same",aiModelId:catalog[1].id,effort:""});
  assert.equal(command("get").selected.aiModelId,catalog[1].id);
  assert.throws(()=>command("select",{connectionId:"device",model:"same",effort:""}),{code:"not_registered"});
  assert.deepEqual(bindings.list("device","other@example.test"),[]);
  assert.deepEqual(bindings.list("other",base.expectedAccountEmail),[]);
  await bind({...base,aiModelId:catalog[0].id,modelIds:[]});
  assert.equal(bindings.list("device",base.expectedAccountEmail).length,1);
  assert.equal(bindings.require("device",base.expectedAccountEmail,catalog[1].id,"same").aiModelId,catalog[1].id);
  assert.throws(()=>bindings.require("device",base.expectedAccountEmail,catalog[0].id,"same"));
});
