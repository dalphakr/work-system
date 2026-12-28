"""Exercise the installed data reader on a clean simulator. No application changes."""
from pathlib import Path
import os
import subprocess

mobile = Path("apps/mobile")
flow = mobile / "ios/WorkSystemUITests/PhoneFlow.swift"
s = flow.read_text()
reader = s.index("final class ReaderFlow:")
source = s[:s.index("final class PhoneFlow:")]
body = s[s.index("    @MainActor\n    func test11Data",reader):s.index("    @MainActor\n    func test12Attachments",reader)]
visit = '''
    @MainActor
    func test12Return() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Data")
        p.tap("Warehouse")
        p.tap("sales")
        _ = try p.openOrders()
        p.capture("orders-on-return")
        p.back()
        p.wait(p.button("orders, Table"), "Return to schema")
        _ = try p.openOrders()
    }
'''
source = source.replace('        try checkpoint("rows", timeout: 85)', '''        RunLoop.current.run(until: Date(timeIntervalSinceNow: 2))
        capture("After selecting orders")
        try checkpoint("rows", timeout: 85)''')
if os.environ["MOBILE_STUDY"] == "label":
    source = source.replace("        orders.tap()", "        orders.coordinate(withNormalizedOffset: CGVector(dx: 0.14, dy: 0.52)).tap()")
flow.write_text(source + 'final class ReaderFlow: XCTestCase {\n' + body + visit + '}\n')
fixture = mobile / "e2e/server.mjs"
fixture.write_text(fixture.read_text().replace('  const kind =\n    req.url', '''  if (req.url?.startsWith("/api/commands/")) {
    const cmd = req.url.split("/").at(-1).split("?")[0];
    if (/^(table|rdb|schema|data)[.]/.test(cmd)) {
      const start = Date.now();
      console.log("Data request", start, cmd);
      response.once("finish", () => console.log("Data response", cmd, response.statusCode, Date.now()-start));
    }
  }
  const kind =
    req.url'''))
probe = mobile / "e2e/ios.spec.ts"
probe.write_text(probe.read_text().replace("startRows = scenario.rowResponses.length;", 'startRows = scenario.rowResponses.length; console.log("Before tap", startRows);').replace('const index = startRows;', 'console.log("After tap", scenario.rowResponses); const index = startRows;').replace("response.writeHead(504).end();", 'console.log("No response for visit",index,scenario.rowResponses); response.writeHead(504).end();'))
subprocess.run(["git", "diff", "--exit-code", "--", "apps/mobile/src", "apps/mobile/ios/WorkSystem", "apps/mobile/public"],check=True)
