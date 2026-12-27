import {randomUUID} from "node:crypto";
import {expect} from "@playwright/test";
import type {Scenario} from "./samples";
import {conversationCommands as c} from "@work-system/protocol/conversations";

export const sampleMessage="I can help with the review.";
export const newEmail="new-member@example.test";
export const newName="Sofia Tan";

export async function links(s:Scenario) {
  const getUrl=async(action:string,input:object)=>{
    const {link}=await s.owner(action,input);
    return s.origin+new URL(link).pathname;
  };
  const reset=await getUrl("auth.createPasswordReset",{memberId:s.peerId});
  const invite=await getUrl("invitation.create",{email:newEmail});
  const channels=c.listChannels.output.parse(await s.owner(c.listChannels.name,{joinedOnly:true}));
  const ch=channels.find(row=>row.name==="announcements");
  if(!ch) throw Error("The test channel was not created.");
  // Test accounts and links are limited to this isolated server.
  const pass1=randomUUID().slice(0,10)+"X!";
  const pass2=randomUUID().slice(0,10)+"Y!";
  return {reset,invite,pass1,pass2,async check(){
    const posts=async()=>c.listThreads.output.parse(await s.owner(c.listThreads.name,{channelId:ch.id})).threads.filter(t=>t.body===sampleMessage);
    await expect.poll(async()=>(await posts()).length).toBe(1);
    const posted=await posts();
    expect(posted[0]?.authorId).not.toBe(s.memberId);
    expect(posted[0]?.authorId).not.toBe(s.peerId);
  }};
}
