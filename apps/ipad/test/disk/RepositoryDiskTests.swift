import Darwin
import Foundation

private struct Failure: Error, CustomStringConvertible {
    let description: String
    init(_ text: String, line: UInt = #line) { description = "Line \(line): \(text)" }
}

private func check(_ condition: Bool, _ message: String, line: UInt = #line) throws {
    if !condition { throw Failure(message, line: line) }
}

private let scopeA = String(repeating: "a1", count: 32)
private let scopeB = String(repeating: "b2", count: 32)
private let scopeC = String(repeating: "c3", count: 32)
private let first = Data("First version\n".utf8)
private let next = Data("Next version\n".utf8)

@MainActor
private struct Fixture {
    let disk: RepositoryDisk
    let root: URL
    var base: URL { root.appendingPathComponent(scopeA) }
    var checkout: URL { base.appendingPathComponent("repo") }

    init(_ root: URL) {
        self.disk = RepositoryDisk(root: root)
        self.root = root
    }

    @discardableResult
    func call(_ op: String, _ path: String, _ options: [String: Any] = [:],
              scope: String = scopeA, error: String? = nil, line: UInt = #line) async throws -> Any {
        var request = options
        request["op"] = op
        request["path"] = path
        let body = try JSONSerialization.data(withJSONObject: request)
        let bytes = try await disk.call(scope: scope, body: body)
        let result = try JSONSerialization.jsonObject(with: bytes) as? [String: Any]
        let failure = result?["error"] as? [String: String]
        let code = failure?["code"]
        guard code == error, let result, result.count == 1,
              failure?["message"]?.contains(root.path) != true,
              error != nil || result["value"] != nil else {
            throw Failure("\(op) \(path) expected \(error ?? "success"), got \(failure ?? [:])", line: line)
        }
        return result["value"] ?? NSNull()
    }

    func read(_ path: String, _ range: (Int, Int)? = nil, scope: String = scopeA) async throws -> Data {
        let answer: Any
        if let (offset, length) = range {
            answer = try await call("readRange", path, ["offset": offset, "length": length], scope: scope)
        } else {
            answer = try await call("readFile", path, scope: scope)
        }
        guard let text = answer as? String, let bytes = Data(base64Encoded: text) else {
            throw Failure("Invalid file response")
        }
        return bytes
    }

    func git(_ args: String...) throws -> String {
        let task = Process()
        task.currentDirectoryURL = checkout
        task.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        task.arguments = ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.quotePath=false"] + args
        let pipe = Pipe()
        task.standardOutput = pipe
        try task.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        task.waitUntilExit()
        try check(task.terminationStatus == 0, "git \(args)")
        return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .newlines)
    }

    func workingCopy() async throws {
        try await call("mkdir", "/clone-in-progress")
        try check(try root.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true,
                  "Backup exclusion not set")
        try await call("mkdir", "/clone-in-progress", error: "EEXIST")
        try await call("mkdir", "/no-parent/child", error: "ENOENT")
        try await call("writeFile", "/clone-in-progress/한글.md", ["data": first.base64EncodedString()])
        try await call("rename", "/clone-in-progress", ["to": "/repo", "exclusive": true])
        try check(try await call("readdir", "/") as? [String] == ["repo"], "Virtual root leaked entries")
        try await call("lstat", "/clone-in-progress", error: "ENOENT")
        try await call("mkdir", "/new-clone")
        try await call("rename", "/new-clone", ["to": "/repo", "exclusive": true], error: "EEXIST")
        try await call("rmdir", "/new-clone")
        try await call("rmdir", "/repo", error: "ENOTEMPTY")
        try await call("unlink", "/repo", error: "EISDIR")
        try await call("readFile", "/repo", error: "EISDIR")
        try await call("writeFile", "/repo", ["data": ""], error: "EISDIR")
        let path = "/repo/한글.md"
        try await call("readdir", path, error: "ENOTDIR")
        try await call("rmdir", path, error: "ENOTDIR")
        try await call("writeFile", path, ["data": "", "exclusive": true], error: "EEXIST")
        try check(try await read(path) == first, "Original name or bytes changed")
        try check(try await call("readdir", "/repo") as? [String] == ["한글.md"], "Missing Korean name")
        try await call("chmod", path, ["mode": 0o4755])
        try await call("writeFile", path, ["data": next.base64EncodedString()])
        let info = try await call("lstat", path) as? [String: Any]
        try check(info?["mode"] as? Int == 0o100700 && info?["size"] as? Int == next.count
            && info?["type"] as? String == "file", "Mode, size or type")
        for key in ["mtimeMs", "ctimeMs", "uid", "gid", "ino"] {
            try check(info?[key] is NSNumber, "Missing stat \(key)")
        }
        let dir = try await call("stat", "/") as? [String: Any]
        try check(dir?["type"] as? String == "directory", "Root metadata")
        try await call("chmod", path, ["mode": 0o644])
        try await call("writeFile", "/repo/new", ["data": first.base64EncodedString(), "mode": 0o100644])
        try await call("rename", "/repo/new", ["to": path])
        try check(try await read(path) == first, "Atomic replacement failed")
        try await call("writeFile", "/repo/empty", ["data": ""])
        try check(try await read("/repo/empty").isEmpty, "Empty file")
        try await call("unlink", "/repo/empty")
        print("Clone promotion, replacement, metadata, Unicode, backup exclusion and POSIX errors passed.")
    }

    func realGit() async throws {
        _ = try git("init", "--quiet", "--template=", ".")
        _ = try git("read-tree", "--empty")
        try check(try await read("/repo/.git/index").starts(with: "DIRC".utf8), "Missing Git index")
        try check(try git("ls-files", "--others") == "한글.md", "Git worktree enumeration")
        let oid = try git("hash-object", "-w", "--", "한글.md")
        let name = "/repo/.git/objects/\(oid.prefix(2))/\(oid.dropFirst(2))"
        let object = try await read(name)
        try await call("unlink", name)
        try await call("writeFile", name, ["data": object.base64EncodedString(), "exclusive": true])
        try check(try git("cat-file", "blob", oid) == "First version", "Git object failed round-trip")
        let ref = "/repo/.git/refs/tags/disk-check"
        try await call("writeFile", ref + ".lock", ["data": Data((oid + "\n").utf8).base64EncodedString()])
        try await call("rename", ref + ".lock", ["to": ref])
        try check(try git("rev-parse", "refs/tags/disk-check") == oid, "Git ref update")
        try await call("unlink", ref)
        print("Real Git identified the working file, index, rewritten loose object and atomically installed ref.")
    }
}

@main
private struct DiskTests {
    @MainActor
    static func main() async {
        do {
            try await run()
        } catch {
            print(error)
            exit(1)
        }
    }

    @MainActor
    static func run() async throws {
        let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
            .appendingPathComponent("Support/Repositories")
        let fixture = Fixture(root)
        try await fixture.workingCopy()
        try await fixture.realGit()
        try await fixture.recovery()
        try await fixture.confinement()
        try await fixture.hostileEntries()
    }
}

private extension Fixture {
    func confinement() async throws {
        for invalid in ["", scopeA.uppercased(), String(scopeA.dropLast()), "../" + scopeA,
                        scopeA + "\0", String(repeating: "g", count: 64)] {
            try await call("stat", "/", scope: invalid, error: "EACCES")
        }
        try await call("stat", "/repo", ["scope": scopeA], scope: scopeB, error: "ENOENT")
        try await call("mkdir", "/repo", scope: scopeB)
        try await call("writeFile", "/repo/한글.md", ["data": next.base64EncodedString()], scope: scopeB)
        try check(try await read("/repo/한글.md") == first, "Cross-scope write")
        try check(try await read("/repo/한글.md", scope: scopeB) == next, "Cross-scope read")
        try await call("rename", "/", ["to": "/old"], error: "EBUSY")
        try await call("rename", "/repo", ["to": "/"], error: "EBUSY")
        try await call("rmdir", "/", error: "EBUSY")
        try await call("mkdir", "/", error: "EEXIST")
        try await call("symlink", "/repo/link", ["to": "/repo"], error: "ENOSYS")
        for path in ["", "repo", "/repo/", "//descendant", "/repo//.git", "/repo/.", "/repo/..",
                     "/repo\\..\\file", "/repo/\0.md", "/repo/../" + scopeB + "/repo", "/repo/\u{301}/../x"] {
            try await call("stat", path, error: "EINVAL")
            try await call("rename", "/repo", ["to": path], error: "EINVAL")
        }
        for alias in [".Git", ".git.", ".git   ", ".\u{200C}GiT", "Git~1", "．Ｇｉｔ", ".git:area"] {
            try await call("mkdir", "/repo/" + alias, error: "EACCES")
            try await call("readFile", "/repo/" + alias + "/index", error: "EACCES")
        }
        try await call("writeFile", "/repo/" + String(repeating: "x", count: 256), ["data": ""],
                       error: "ENAMETOOLONG")
        let canonical = "/repo/caf\u{e9}"
        try await call("writeFile", canonical, ["data": first.base64EncodedString()])
        try await call("mkdir", "/repo/na\u{ef}ve")
        for alias in ["/repo/cafe\u{301}", "/repo/CAf\u{e9}"] {
            let native = base.path + alias
            if FileManager.default.fileExists(atPath: native) {
                try await call("readFile", alias, error: "EEXIST")
                try await call("writeFile", alias, ["data": ""], error: "EEXIST")
                try await call("unlink", alias, error: "EEXIST")
                try await call("rename", "/repo/한글.md", ["to": alias], error: "EEXIST")
            }
        }
        try await call("writeFile", "/repo/nai\u{308}ve/new", ["data": ""], error: "EEXIST")
        try check(try await read(canonical) == first, "Alias replaced existing file")
        print("Scope separation, traversal, Git metadata aliases and APFS name collisions passed.")
    }

    func hostileEntries() async throws {
        let manager = FileManager.default
        let outside = root.deletingLastPathComponent().appendingPathComponent("Other")
        let victim = outside.appendingPathComponent("untouched")
        try manager.createDirectory(at: outside, withIntermediateDirectories: false)
        try first.write(to: victim)
        let linked = checkout.appendingPathComponent("linked")
        try manager.createSymbolicLink(at: linked, withDestinationURL: victim)
        try manager.createSymbolicLink(at: checkout.appendingPathComponent("jump"), withDestinationURL: outside)
        try manager.createSymbolicLink(at: root.appendingPathComponent(scopeC), withDestinationURL: outside)
        try await call("readFile", "/untouched", scope: scopeC, error: "ELOOP")
        try await Fixture(linked).call("mkdir", "/repo", error: "ELOOP")
        try await Fixture(root.appendingPathComponent(scopeC).appendingPathComponent("missing"))
            .call("mkdir", "/repo", error: "ELOOP")
        try check(!manager.fileExists(atPath: outside.appendingPathComponent("missing").path), "Root link")
        for path in ["/repo/linked", "/repo/jump/untouched"] {
            for op in ["stat", "lstat", "readFile", "readRange", "unlink", "rmdir", "writeFile", "chmod", "rename"] {
                try await call(op, path, ["mode": 0o755, "data": "", "length": 1, "offset": 0, "to": "/new"],
                               error: "ELOOP")
            }
            try await call("rename", "/repo/한글.md", ["to": path], error: "ELOOP")
        }
        try await call("mkdir", "/repo/jump/new", error: "ELOOP")
        let hard = checkout.appendingPathComponent("hard")
        try manager.linkItem(at: victim, to: hard)
        for op in ["readFile", "unlink", "writeFile", "chmod"] {
            try await call(op, "/repo/hard", ["data": "", "mode": 0o755], error: "EMLINK")
        }
        try check(mkfifo(checkout.appendingPathComponent("fifo").path, 0o600) == 0, "mkfifo")
        try await call("readFile", "/repo/fifo", error: "EACCES")
        try check(try Data(contentsOf: victim) == first, "External file modified")
        try check(try manager.contentsOfDirectory(atPath: outside.path) == ["untouched"], "External entries")
        print("Root, scope, directory and file symlinks, hard links, FIFOs and rename targets passed.")
    }
}

private extension Fixture {
    func recovery() async throws {
        let path = "/repo/media.bin"
        var bytes = Data(repeating: 0xff, count: 2 * 1024 * 1024 + 2)
        bytes[196608] = 0
        bytes[196609] = 1
        let encoded = bytes.base64EncodedString()
        try await call("writeFile", path, ["data": first.base64EncodedString()])
        for invalid in ["!!invalid!!", "====", "AA=A", "Zg==AAAA", "abc", "A==="] {
            try await call("writeFile", path, ["data": invalid], error: "EINVAL")
        }
        try await call("writeFile", path, ["mode": -1, "data": encoded], error: "EINVAL")
        try await call("writeFile", path, ["data": "", "mode": 65536], error: "EINVAL")
        try await call("writeFile", path, error: "EINVAL")
        try await call("writeFile", path, ["data": 0], error: "EINVAL")
        try await call("readRange", path, ["offset": -1, "length": 1], error: "EINVAL")
        try await call("readRange", path, ["offset": 0, "length": -1], error: "EINVAL")
        try await call("readRange", path, ["offset": 0, "length": 1.5], error: "EINVAL")
        try check(try await read(path) == first, "Invalid request modified original")
        try await interruptedWrite(path, encoded: encoded)
        try check(try await read(path) == first, "Partial write replaced original")
        let pending = root.appendingPathComponent(".\(scopeA).pending")
        try check(!FileManager.default.fileExists(atPath: pending.path), "Failed write left a pending file")
        // Simulate termination before rename. Recovery is allowed to discard
        // only this scope's uncommitted bytes, never another scope's writes.
        try next.write(to: pending)
        let other = root.appendingPathComponent(".\(scopeB).pending")
        try first.write(to: other)
        let reopened = Fixture(root)
        try check(try await reopened.read(path) == first, "Interrupted save on reopen")
        try await reopened.call("writeFile", path, ["data": encoded])
        try check(try Data(contentsOf: other) == first, "Recovery discarded a different scope")
        try check(try await reopened.read(path) == bytes, "Retry did not install complete data")
        try check(try await reopened.read(path, (196606, 196612)) == bytes[196606..<393218], "Unaligned range")
        try check(try await reopened.read(path, (bytes.count - 2, Int.max)) == bytes.suffix(2), "Short range")
        try check(try await reopened.read(path, (Int.max, Int.max)).isEmpty, "Read past EOF")
        try check(try await reopened.read(path, (0, 0)).isEmpty, "Zero-length read")
        try check(!FileManager.default.fileExists(atPath: pending.path), "Left a temporary file")
        print("Malformed requests, partial write failure, crash recovery, retry and byte ranges passed.")
    }

    private func interruptedWrite(_ path: String, encoded: String) async throws {
        // In this disposable test process, allow one whole write and part of
        // the second before the kernel rejects any further bytes.
        var original = rlimit()
        try check(getrlimit(RLIMIT_FSIZE, &original) == 0, "getrlimit")
        let previous = signal(SIGXFSZ, SIG_IGN)
        defer { signal(SIGXFSZ, previous) }
        var limited = original
        limited.rlim_cur = 1024 * 1024 + 193
        try check(setrlimit(RLIMIT_FSIZE, &limited) == 0, "setrlimit")
        defer { precondition(setrlimit(RLIMIT_FSIZE, &original) == 0) }
        try await call("writeFile", path, ["data": encoded], error: "EFBIG")
    }
}
