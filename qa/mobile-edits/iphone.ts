import {spawn} from "node:child_process";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {createServer} from "node:http";
import {fileURLToPath} from "node:url";
import {expect} from "@playwright/test";
import {test} from "./samples";

test("the iPhone keeps the draft when a second edit overtakes the first read",async({scenario:s})=>{
 test.setTimeout(805000);
 const body="The latest review date is in progress.";
 const created=await s.guest("thread.create",{id:randomUUID(),channelId:s.channelId,parentThreadId:s.threadId,body});
 const edit=async(body:string)=>s.guest("thread.update",{threadId:created.id,body});
 const route="/"+randomUUID();
 let failure:unknown;
 let triggered=false,whileAway=false;
 const last="Confirmed for 17 June.";
 const local=createServer(async(req,res)=>{
    if(req.method==="POST" && req.url===route+"/away" && triggered && !whileAway){
        try{
            whileAway=true;
            await s.guest("thread.create",{id:randomUUID(),channelId:s.channelId,parentThreadId:s.threadId,body:"The chart is available too."});
            res.writeHead(204).end();
        }catch(e){ failure=e;res.writeHead(500).end(); }
        return;
    }
    if(req.method!=="POST"||req.url!==route||triggered){res.writeHead(404).end();return}
    triggered=true;
    try{
        expect(await s.exerciseRecovery()).toBe("recovery-ready");
        const read=s.waitForHistory();
        await edit("Updated to 15 June.");
        const held = await Promise.race([read,delay(6800,"no-push")]);
        console.log("SNAPSHOT",held);
        await edit(last);
        if(process.env.EDIT_CHECK==="revised")expect(held).toBe("held-old-reply");
        const seen=(await s.guest("thread.listReplies",{threadId:s.threadId})).threads.filter(t=>t.id===created.id);
        expect(seen.map(t=>t.body)).toEqual([last]);
        res.writeHead(204).end();
    }catch(err){failure=err;res.writeHead(500).end()}
 });
 local.listen(0,"127.0.0.1");
 try {
   await once(local,"listening");const addr=local.address();
   if(!addr||typeof addr==="string")throw Error("Missing test port");
   const child=spawn("python3",[fileURLToPath(new URL("../scripts/run-xctest.py",import.meta.url))],{env:{
     ...process.env,MOBILE_TEST_ORIGIN:s.origin,MOBILE_TEST_PASSWORD:s.password,
     MOBILE_EDIT_URL:"http://127.0.0.1:"+addr.port+route,
   },stdio:"inherit"});
   const [code]=await once(child,"exit");
   if(failure)throw failure;
   expect(code).toBe(0);
   expect(triggered).toBe(true);
   if(process.env.EDIT_CHECK==="revised"){
     expect(whileAway).toBe(true);
     const stored=(await s.guest("thread.listReplies",{threadId:s.threadId})).threads;
     expect(stored.filter(t=>t.authorId===s.peerId&&t.body==="The chart is available too.")).toHaveLength(1);
     expect(stored.filter(t=>t.authorId===s.memberId&&t.body==="Keep this draft.")).toHaveLength(1);
     expect(stored.filter(t=>t.id===created.id).map(t=>t.body)).toEqual([last]);
     console.log("The other account sees one reply and the final edit together after resume.");
   }
 }finally{local.closeAllConnections();local.close()}
});
