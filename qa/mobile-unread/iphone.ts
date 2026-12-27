import {spawn} from "node:child_process";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import {createServer} from "node:http";
import {fileURLToPath} from "node:url";
import {expect} from "@playwright/test";
import {test} from "./samples";
import {messages,names} from "./unread-phone-steps";

test("the installed tab bar follows each member's changes",async({scenario:s})=>{
 test.setTimeout(540000);
 const control=await messages(s);
 const prefix="/"+randomUUID()+"/";
 let failure:unknown;
 const steps=names.map((key,i)=>prefix+key);
 const local=createServer(async(req,res)=>{
    const i=steps.indexOf(req.url||"");
    if(req.method!=="POST"||i<0){res.writeHead(404).end();return;}
    try{await control.advance(i);res.writeHead(204).end();}
    catch(e){failure=e;res.writeHead(409).end();}
 });
 local.listen(0,"127.0.0.1");
 try{
    await once(local,"listening");
    const addr=local.address();
    if(!addr||typeof addr==="string")throw Error("No loopback port");
    const child=spawn("python3",[fileURLToPath(new URL("../scripts/run-xctest.py",import.meta.url))],{
      stdio:"inherit",env:{...process.env,MOBILE_TEST_ORIGIN:s.origin,MOBILE_TEST_PASSWORD:s.password,
        MOBILE_UNREAD_FLOW:names.join(","),MOBILE_UNREAD_URL:"http://127.0.0.1:"+addr.port+prefix},
    });
    const [code]=await once(child,"exit");
    expect(code).toBe(0);
    control.finished();
 }finally{
    local.closeAllConnections();local.close();
    if(failure)throw failure;
 }
});
