import Foundation

/// The macOS integration harness replaces only UIKit presentation. It uses the
/// same compiled iPad bundle, listener, device store, cookies and socket actors.
@main enum WorkspaceHost {
    static func main() async throws {
        guard (3...4).contains(CommandLine.arguments.count) else { throw PadFailure.badRequest }
        // TMPDIR can use a short symlink for PostgreSQL's Unix-domain socket.
        let storage = URL(fileURLWithPath:CommandLine.arguments[1],isDirectory:true).resolvingSymlinksInPath()
        let dist = URL(fileURLWithPath:CommandLine.arguments[2],isDirectory:true)
        let state = storage.appendingPathComponent("fixture.json")
        let saved = try? JSONDecoder().decode(PadVault.self, from:Data(contentsOf:state))
        let remote = CommandLine.arguments.count == 4 ? CommandLine.arguments[3] : nil
        // Deliberately no outbound Git HTTP in the local test harness.
        let controller = PadSession(root:storage,state:saved ?? PadVault(),exchangeGit:{ request, repo, auth, _ in
            guard let remote, repo == "project-flow/fixture" else { throw PadFailure.denied }
            let http = try GitTransport.request(request,repository:repo,credentials:auth)
            return try packed(remote,request:request,http:http)
        }) { vault in
            try JSONEncoder().encode(vault).write(to:state,options:.atomic)
        }
        let nonce = try deviceSecret()
        let server = try PadLoopback(port:0,nonce:nonce) { request in
            if request.target == "/__ipad/checkout", var params = try? padObject(request.body),
               var choice = params["folder"] as? PadObject {
                let folder = storage.appendingPathComponent("Documents", isDirectory:true)
                do {
                    try FileManager.default.createDirectory(at:folder, withIntermediateDirectories:true)
                    let picked = choice["method"] as? String == "clone" ? folder :
                        folder.appendingPathComponent("fixture",isDirectory:true)
                    let stamp = await controller.epoch
                    choice["grantId"] = try await controller.rememberSelection(picked, epoch:stamp)["grantId"]
                    params["folder"] = choice
                    return try await controller.repository(params)
                } catch { return .failure("folder_missing","Could not select the fixture folder.",400) }
            }
            return await controller.respond(request,assets:dist)
        }
        let port = try await server.start()
        await controller.start(port)
        send(["port":Int(port), "token":nonce])
        for try await line in FileHandle.standardInput.bytes.lines {
            guard let object = try? padObject(Data(line.utf8)), let id = object["id"] as? String else { continue }
            // Only the test process can stand in for an administrator starting
            // GitHub App registration. Do not call GitHub or create a real app.
            if object["action"] as? String == "testGitHubForm" {
                let address = "https://github.com/settings/apps/new?state=" + String(repeating:"a",count:43)
                let manifest = #"{"name":"Project 서울","url":"https://workspace.example"}"#
                try await controller.rememberApproval(command:"projects.github.beginApp",
                    result:["url":address,"manifest":manifest])
                let link = try await controller.takeApproval(["step":"create-app","address":address])
                send(["testGitHubForm":link.absoluteString])
                continue
            }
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

    static func packed(_ remote:String, request:GitTransport.Input, http:URLRequest) throws -> PadResponse {
        let advert = request.method == "GET"
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath:"/usr/bin/git")
        proc.arguments = ["-c", "core.hooksPath=/dev/null", String(request.service.dropFirst(4)), "--stateless-rpc"]
                       + (advert ? ["--advertise-refs"] : []) + [remote]
        proc.environment = ["PATH":"/usr/bin:/bin", "GIT_CONFIG_GLOBAL":"/dev/null",
                            "GIT_CONFIG_NOSYSTEM":"1","GIT_TERMINAL_PROMPT":"0","GIT_ALLOW_PROTOCOL":"file"]
        let input = Pipe()
        let output = Pipe()
        proc.standardInput = input
        proc.standardOutput = output
        try proc.run()
        let sent = http.httpBody ?? Data()
        DispatchQueue.global().async {
            try? input.fileHandleForWriting.write(contentsOf:sent)
            try? input.fileHandleForWriting.close()
        }
        var data = Data()
        if advert {
            let header = "# service=\(request.service)\n"
            data.append(Data((String(format:"%04x",header.utf8.count + 4) + header + "0000").utf8))
        }
        data.append(try output.fileHandleForReading.readToEnd() ?? Data())
        proc.waitUntilExit()
        guard proc.terminationStatus == 0, let mime = http.value(forHTTPHeaderField:"Accept") else {
            throw PadFailure.invalidReply
        }
        return PadResponse(status:200,headers:["content-type":mime],body:data)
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
