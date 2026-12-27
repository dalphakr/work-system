import {randomUUID} from 'node:crypto';
import {expect} from "@playwright/test";
import {conversationCommands as c} from "@work-system/protocol/conversations";
import type {Scenario} from "./samples";

type CountState={channels:number, direct:number, threads:number, dm:number, notifications:number};
export const names=[
  "152-all-read","153-only-dm","154-only-channel","155-only-followed",
  "156-dm-followed","157-combined","158-muted","159-clear-again",
];
export async function messages(s:Scenario) {
 const home=c.listChannels.output.parse(await s.owner(c.listChannels.name,{joinedOnly:true}));
 const channels=new Set(home.map(v=>v.id));
 expect(channels.has(s.directId)).toBe(false);
 const clear=()=>s.owner(c.readAll.name,{});
 const post=async (body:string,where:object)=>c.createThread.output.parse(await s.guest(c.createThread.name,{id:randomUUID(),body,...where}));
 const plan:[CountState,()=>Promise<unknown>][]=[
    [{channels:0,direct:0,threads:0,dm:0,notifications:0},clear],
    [{channels:0,direct:1,threads:0,dm:1,notifications:1},()=>post("Would you review this?",{channelId:s.directId})],
    [{channels:1,direct:0,threads:0,dm:0,notifications:0},async()=>{await clear();await post("First signed by Lisa",{channelId:s.channelId})}],
    [{channels:0,direct:0,threads:1,dm:0,notifications:1},async()=>{await clear();await s.owner(c.follow.name,{threadId:s.threadId});await post("Yes, let's adjust the budget.",{parentThreadId:s.threadId})}],
    [{channels:0,direct:1,threads:1,dm:1,notifications:2},()=>post("Ping from DM",{channelId:s.directId})],
    [{channels:1,direct:1,threads:1,dm:1,notifications:2},()=>post("New topic",{channelId:s.channelId})],
    [{channels:0,direct:0,threads:0,dm:0,notifications:0},async()=>{await clear();await s.owner(c.setLevel.name,{channelId:s.channelId,level:"muted"});await post("One muted update",{channelId:s.channelId})}],
    [{channels:0,direct:0,threads:0,dm:0,notifications:0},clear],
 ];
 let next=0;
 async function advance(i:number) {
    expect(next).toBe(i);
    const [wanted,run]=plan[i]!;
    await run();
    const row=c.summary.output.parse(await s.owner(c.summary.name,{excludePrivateThreads:true,excludeRunEvents:true}));
    const {notifications,threads,dm,unreadChannelIds}=row;
    const actual={notifications,threads,dm,
      channels:unreadChannelIds.filter(x=>channels.has(x)).length,direct:unreadChannelIds.filter(x=>x===s.directId).length};
    expect(actual,names[i]).toEqual(wanted);
    next++;
    console.log("PHONE_UNREAD",names[i],JSON.stringify({...actual,home:row.home}));
    return actual;
 }
 return {advance,finished(){expect(next).toBe(names.length)}};
}
