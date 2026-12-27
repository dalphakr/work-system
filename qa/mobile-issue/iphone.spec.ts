import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {expect} from "@playwright/test";
import {test} from "./samples";
import {phonePulls,replyDraft,stageIssue,verifyDuringAlert} from "./issue-phone";

test("the native app keeps the reply after an issue-only refusal",async({scenario})=>{
  test.setTimeout(500000);
  const kind=phonePulls.find(mode=>mode===process.env.MOBILE_PULL);
  if(!kind||!process.env.MOBILE_SIMULATOR_ID) throw Error("Dedicated simulator and pull type required");
  const proof=await stageIssue(scenario,kind);
  await verifyDuringAlert(proof,async url=>{
    const child=spawn("python3",[fileURLToPath(new URL("../scripts/run-xctest.py",import.meta.url))],{
      stdio:"inherit",env:{...process.env,
          MOBILE_TEST_ORIGIN:scenario.origin,MOBILE_TEST_PASSWORD:scenario.password,
          MOBILE_ISSUE_OBSERVER:url,MOBILE_ISSUE_DRAFT:replyDraft,MOBILE_ISSUE_KIND:kind},
    });
    const [code]=await once(child,"exit");
    expect(code).toBe(0);
  });
});
