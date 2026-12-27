import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {createServer} from "node:http";
import {expect} from "@playwright/test";
import {conversationCommands as c} from "@work-system/protocol/conversations";
import {startIssueRace} from "./issue-race";
import type {Scenario} from "./samples";

export const replyDraft = "Hold this note until review.";
export const phonePulls = ["files", "data", "mixed"] as const;
export type PhonePull = typeof phonePulls[number];

export async function stageIssue(scenario: Scenario, kind: PhonePull) {
  const race=await startIssueRace(scenario,kind);
  const {threadId}=scenario;
  async function children() {
    const result=c.listReplies.output.parse(await scenario.guest(c.listReplies.name,{threadId}));
    return result.threads.filter(p=>p.type!=="pr").map(post=>({id:post.id, body:post.body}));
  }
  const before=await children();
  expect(before.some(post=>post.body===replyDraft)).toBeFalsy();
  expect(before.length).toBeGreaterThan(0);
  let refusalChecked=false;
  return {
    status:race.status, kind,
    async verifyRefused() {
      expect(refusalChecked).toBe(false);
      await race.verifyRefused();
      expect(scenario.issueAttempts).toEqual([{threadId,status:race.status,issueOnly:true}]);
      expect(await children()).toEqual(before);
      refusalChecked=true;
    },
    async verifyCorrection() {
      expect(refusalChecked).toBe(true);
      await race.verifyExplicitSave({priority:"low"});
      expect(scenario.issueAttempts[1]).toEqual({threadId,priority:"low"});
      expect(await children()).toEqual(before);
      console.log("Phone issue transition",kind, race.status, scenario.issueResponses,
        "unchanged issue, linked pull and reply count before explicit priority edit");
    },
  };
}

// The test runner, never the app, visits this endpoint after it has seen a
// refusal. Do not allow a second change until the stored fields have been read.
export async function verifyDuringAlert(race: Awaited<ReturnType<typeof stageIssue>>,
  operate:(url:string)=>Promise<void>) {
  const route="/"+randomUUID();
  let checked=false;
  let error:unknown;
  const controller=createServer(async (req,res)=>{
    if (req.method!=="POST"||req.url!==route||checked) {
      res.writeHead(404).end();return;
    }
    checked=true;
    try {
      await race.verifyRefused();
      res.writeHead(204).end();
    } catch(e) {
      error=e;
      res.writeHead(409).end();
    }
  });
  controller.listen(0,"127.0.0.1");
  try {
    await once(controller,"listening");
    const addr=controller.address();
    if(!addr||typeof addr==="string") throw Error("No local port");
    await operate("http://127.0.0.1:"+addr.port+route);
    expect(checked).toBe(true);
    await race.verifyCorrection();
  } finally {
    controller.closeAllConnections();
    controller.close();
    if(error) throw error;
  }
}
