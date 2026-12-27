import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {expect} from "@playwright/test";
import {test} from "./samples";

test("measure platform accessibility checks on the installed phone",async({scenario:s})=>{
  test.setTimeout(1_820_000);
  const child=spawn("python3",[fileURLToPath(new URL("../scripts/run-xctest.py",import.meta.url))],{
    stdio:"inherit",env:{...process.env,MOBILE_TEST_ORIGIN:s.origin,MOBILE_TEST_PASSWORD:s.password},
  });
  const [code]=await once(child,"exit");
  expect(code).toBe(0);
});
