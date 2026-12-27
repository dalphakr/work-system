"""Disposable iOS simulator probe. Record only event tags, durations, booleans and counters."""
from pathlib import Path
import os
root=Path("apps/mobile")
def splice(path,a,b):
    s=path.read_text()
    if s.count(a)!=1:raise ValueError((path,a,s.count(a)))
    path.write_text(s.replace(a,b))
session=root/"ios/WorkSystem/WorkspaceSession.swift"
def trace(a,b):splice(session,a,b)
trace('import Foundation',r'''import Foundation

@MainActor
func markQA(_ label:String) {
    let directory=FileManager.default.urls(for:.documentDirectory,in:.userDomainMask)[0]
    let dest=directory.appendingPathComponent("study.txt")
    if !FileManager.default.fileExists(atPath:dest.path) {FileManager.default.createFile(atPath:dest.path,contents:nil)}
    if let f=try? FileHandle(forWritingTo:dest){
        defer {try? f.close()}
        _=try? f.seekToEnd()
        try? f.write(contentsOf:Data("WS_LIVE \(Date().timeIntervalSince1970) \(label)\n".utf8))
    }
}''')
trace("        let previous = socket","        if socket != nil {markQA(\"stopping socket\")}\n        let previous = socket")
trace("        ws.resume()",r'''        markQA("ws resume")
        ws.resume()''')
trace('                self?.emit?(["event": "online"',r'''                markQA("initial ping answered")
                self?.emit?(["event": "online"''')
trace("                    let message = try await ws.receive()",'''                    let message = try await ws.receive()
                    switch message{
                    case .data: markQA("received bytes")
                    case .string: markQA("received text")
                    @unknown default: markQA("unknown message")
                    }''')
trace('                    self?.socket = nil',r'''                    markQA("socket error \((error as NSError).code) \(ws.closeCode.rawValue)")
                    self?.socket = nil''')
ctrl=root/"ios/WorkSystem/WorkspaceController.swift"
splice(ctrl,"          window.__mobileBoot = [];",'''          window.__mobileBoot = [];
          function traceLife() {
            window.webkit.messageHandlers.workSystemMobile.postMessage({op:"observeVisibility",id:"trace",hidden:document.hidden});
          }
          document.addEventListener("visibilitychange",traceLife);
          window.addEventListener("pageshow",traceLife);''')
splice(ctrl,'    func receive(_ args: [String: Any]) {',r'''    func receive(_ args: [String: Any]) {
        if let op=args["op"] as? String {
            if op == "observeVisibility" {markQA((args["hidden"] as? Bool) == true ? "hidden" : "visible"); return}
            if op == "stream" || op == "stop" {markQA("command \(op), foreground \(foreground)")}
            if let name=args["name"] as? String, ["unread.getSummary","channel.list","thread.listInChannel","dm.list"].contains(name) {markQA("req "+name)}
            if op == "tabs", let badges=args["badges"] as? [String:Int] {
                markQA("tabs \(badges["home"] ?? -2) \(badges["dm"] ?? -2) \(badges["notes"] ?? -2)")
            }
        }''')
splice(ctrl,'try await session.perform(op, args: args)',r'''try await session.perform(op, args: args)
                    if args["name"] as? String=="unread.getSummary" {markQA("response for summary")}''')
splice(ctrl,'session.emit = { [weak self] in self?.send($0) }',r'''session.emit = { [weak self] item in
            if let event=item["event"] as? String, ["online","offline","push"].contains(event){markQA("to JS "+event)}
            self?.send(item)
        }''')
script=root/"scripts/simulator.sh"
splice(script,'  if [ -n "$device" ]; then',r'''  if [ -n "$device" ]; then
    if data_dir=$(xcrun simctl get_app_container "$device" app.work-system.mobile data) && [ -e "$data_dir/Documents/study.txt" ]; then
        grep '^WS_LIVE ' "$data_dir/Documents/study.txt" || true
    fi''')
server=root/"e2e/server.mjs"
splice(server,'const stop = attachEvents(','''server.server.on("upgrade", (req)=>{
  console.log("WS_UPGRADE",!!req.headers.cookie,!!req.headers.origin);
});
const stop = attachEvents(''')
# This run observes only the simulator. Never bundle this probe for other destinations.
assert os.environ.get("SIMULATOR_STUDY")=="on"
