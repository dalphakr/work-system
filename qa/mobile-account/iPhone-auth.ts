import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {expect} from "@playwright/test";
import {test} from "./samples";
import {links,newName,sampleMessage} from "./auth-phone-links";

test("reset and invitation on the native iPhone app", async({scenario:s})=>{
  test.setTimeout(1020000);
  const docs=await links(s);
  const child=spawn("python3",[fileURLToPath(new URL("../scripts/run-xctest.py",import.meta.url))],{
    stdio:"inherit",env:{...process.env,MOBILE_LINK_INVITE:docs.invite,MOBILE_LINK_RESET:docs.reset,
    MOBILE_LINK_PASS1:docs.pass1,MOBILE_LINK_PASS2:docs.pass2,MOBILE_LINK_NAME:newName,MOBILE_LINK_BODY:sampleMessage,MOBILE_LINK_EMAIL:s.peerEmail},
  });
  const [code]=await once(child,"exit");
  expect(code).toBe(0);
  await docs.check();
});
