import Foundation

/// The macOS integration harness replaces only UIKit presentation. It uses the
/// same compiled iPad bundle, listener, device store, cookies and socket actors.
@main enum WorkspaceHost {
    static func main() async throws {
        guard CommandLine.arguments.count == 3 else { throw PadFailure.badRequest }
        let storage = URL(fileURLWithPath:CommandLine.arguments[1],isDirectory:true)
        let dist = URL(fileURLWithPath:CommandLine.arguments[2],isDirectory:true)
        let state = storage.appendingPathComponent("fixture.json")
        let saved = try? JSONDecoder().decode(PadVault.self, from:Data(contentsOf:state))
        let controller = PadSession(root:storage,state:saved ?? PadVault()) { vault in
            try JSONEncoder().encode(vault).write(to:state,options:.atomic)
        }
        let nonce = try deviceSecret()
        let server = try PadLoopback(port:0,nonce:nonce) { request in
            await controller.respond(request,assets:dist)
        }
        let port = try await server.start()
        await controller.start(port)
        send(["port":Int(port), "token":nonce])
        for try await line in FileHandle.standardInput.bytes.lines {
            guard let object = try? padObject(Data(line.utf8)), let id = object["id"] as? String else { continue }
            if object["action"] as? String == "unsubscribe" {
                await controller.unsubscribe(id)
                continue
            }
            guard let path = object["path"] as? String, let after = object["after"] as? Int else { continue }
            do {
                try await controller.subscribe(id:id,path:path,after:after,fromLatest:object["latest"] as? Bool == true) { item in
                    send(["id":item.id,"type":item.type,"text":item.text,"code":item.code])
                }
            } catch { send(["id":id,"type":"close","code":1006]) }
        }
        await controller.stop()
        server.stop()
    }

    private static let lock = NSLock()
    private static func send(_ object: PadObject) {
        guard var data = try? padJSON(object) else { return }
        data.append(10)
        lock.lock()
        FileHandle.standardOutput.write(data)
        lock.unlock()
    }
}
