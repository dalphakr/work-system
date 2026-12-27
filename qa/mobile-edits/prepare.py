"""Add only a black-box XCTest and an isolated server scenario to a fresh checkout."""
from pathlib import Path
import subprocess, shutil, os
base=Path("apps/mobile")
here=Path(__file__).resolve().parent
flow=base/"ios/WorkSystemUITests/PhoneFlow.swift"
original=flow.read_text()
version=os.environ.get("EDIT_CHECK","original")
assert version in ("original","revised")
suite=(here/(version+"-iphone.swift")).read_text()
flow.write_text(original[:original.index("final class PhoneFlow: XCTestCase")]+suite)
test=base/"scripts/run-xctest.py"
s=test.read_text()
test.write_text(s[:s.index("fixture = {")]+'''fixture = {key: os.environ.pop(key) for key in list(os.environ) if key in ("MOBILE_TEST_ORIGIN","MOBILE_TEST_PASSWORD","MOBILE_EDIT_URL")}
'''+s[s.index("for target in targets:"):])
# The archived test fixture calls intercept() with no argument. Supply
# the raw request to this one-use test hook, as on the revised branch.
mock=Path("apps/server/test/command-http.fixture.mjs")
if mock.exists():
    raw=mock.read_text()
    if version=="original":
        assert raw.count("await intercept();")==1
        mock.write_text(raw.replace("await intercept();","await intercept(c.req.raw);"))
    else:
        assert "await intercept(c.req.raw);" in raw
fixture=base/"e2e/server.mjs"
code=fixture.read_text()
start=code.index("function exerciseRecovery() {")
end=code.index('  process.send?.("recovery-ready");',start)
fixture.write_text(code[:start]+"""function exerciseRecovery() {
  server.beforeNextCommand("thread.listReplies",async(request)=>{
    if(!server.origin.startsWith("http://127.0.0.1:")) throw Error("Only a test fixture is permitted");
    const res=await fetch(server.origin+"/api/commands/thread.listReplies",{
      method:"POST",body: await request.text(),headers:{
        cookie:request.headers.get("cookie")||"",origin:server.origin,"content-type":"application/json"
      },redirect:"error"
    });
    const value=await res.json();
    const current=value.threads?.find(v=>v.body==="Updated to 15 June.");
    process.send?.(current?"held-old-reply":"wrong-reply");
    await delay(2500);
    return Response.json(value,{status:res.status});
  });
"""+code[end:])
sample=base/"e2e/samples.ts"
s=sample.read_text()
assert s.count('exerciseRecovery() {')==1
sample.write_text(s.replace('exerciseRecovery() {','waitForHistory(){return receive()},exerciseRecovery() {').replace('exerciseRecovery(): Promise<string>;','waitForHistory():Promise<unknown>; exerciseRecovery(): Promise<string>;'))
shutil.copyfile(here/"iphone.ts",base/"e2e/ios.spec.ts")
script=base/"scripts/simulator.sh"
s=script.read_text()
cut=s.index("ditto -c -k")
script.write_text(s[:cut]+s[s.index("xcrun simctl bootstatus",cut):])
subprocess.run(["git","diff","--exit-code","--","apps/mobile/src","apps/mobile/ios/WorkSystem","apps/mobile/public","apps/server/src","packages"],check=True)
