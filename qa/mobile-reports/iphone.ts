import {spawn} from "node:child_process";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import {fileURLToPath} from "node:url";
import {expect} from "@playwright/test";
import {test,reportText,reportPath} from "./samples";

test("open a posted report and the same region breakdown in the GitHub project",async({scenario:s})=>{
  test.setTimeout(745000);
  const read=async()=>await s.owner("projects.files.read",{projectId:s.projectId,path:reportPath});
  const revision=await read();
  expect(revision.content).toBe(reportText);
  const post=await s.guest("thread.create",{id:randomUUID(),body:reportText,channelId:s.channelId});
  const child=spawn("python3",[fileURLToPath(new URL("../scripts/run-xctest.py",import.meta.url))],{
    stdio:"inherit",env:{...process.env,MOBILE_TEST_ORIGIN:s.origin,MOBILE_TEST_PASSWORD:s.password},
  });
  const [code]=await once(child,"exit");
  const after=await read();
  expect(after.revision).toBe(revision.revision);
  expect(after.content).toBe(reportText);
  const message=await s.guest("thread.get",{threadId:post.id});
  expect(message.thread.body).toBe(reportText);
  expect(code).toBe(0);
});
