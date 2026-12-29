import Darwin
import Foundation

/// One instance owns a dedicated, app-private directory. The native host verifies
/// access and derives the scope. Only the trusted repository service can address Git metadata.
actor RepositoryDisk {
    private let root: URL
    private var base: Int32 = -1

    init(root: URL) {
        self.root = root
    }

    deinit {
        if base >= 0 { close(base) }
    }

    private struct Request: Decodable {
        let op: String
        let path: String
        let to: String?
        let data: String?
        let offset: Int?
        let length: Int?
        let mode: mode_t?
        let exclusive: Bool?
    }

    func call(scope: String, body: Data) throws -> Data {
        do {
            guard scope.utf8.count == 64,
                  scope.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
            else { throw POSIXError(.EACCES) }
            try Task.checkCancellation()
            let request = try JSONDecoder().decode(Request.self, from: body)
            let path = try components(request.path)
            let destination = try request.to.map(components)
            if base < 0 { base = try openStorage(root) }
            let directory = try Entry(base, scope).openDirectory(create: true)
            defer { close(directory) }
            return try withEntry(directory, path) { item in
                switch request.op {
                case "stat", "lstat":
                    let info = try item.require()
                    return try reply([
                        "size": info.st_size, "ino": info.st_ino, "mode": info.st_mode,
                        "uid": info.st_uid, "gid": info.st_gid,
                        "type": info.isFolder ? "directory" : "file",
                        "ctimeMs": milliseconds(info.st_ctimespec),
                        "mtimeMs": milliseconds(info.st_mtimespec)
                    ] as [String: Any])
                case "readFile":
                    return try item.read(offset: 0, length: nil)
                case "readRange":
                    guard let offset = request.offset, let length = request.length,
                          offset >= 0, length >= 0 else { throw POSIXError(.EINVAL) }
                    return try item.read(offset: offset, length: length)
                case "readdir":
                    return try reply(item.names())
                case "mkdir":
                    guard item.info == nil else { throw POSIXError(.EEXIST) }
                    try checked(mkdirat(item.parent, item.name, 0o700))
                case "writeFile":
                    // Foundation also decodes malformed padding such as four '=' bytes.
                    // Require a canonical encoding before replacing an existing working file.
                    guard let encoded = request.data, let data = Data(base64Encoded: encoded),
                          data.base64EncodedString() == encoded else { throw POSIXError(.EINVAL) }
                    if item.info?.isFolder == true { throw POSIXError(.EISDIR) }
                    if request.exclusive == true, item.info != nil { throw POSIXError(.EEXIST) }
                    let mode = request.mode ?? item.info?.st_mode ?? 0o600
                    try replace(item, scope: scope, data: data, mode: mode)
                case "rename":
                    guard let to = destination else { throw POSIXError(.EINVAL) }
                    guard !path.isEmpty, !to.isEmpty else { throw POSIXError(.EBUSY) }
                    try item.require()
                    try withEntry(directory, to) { target in
                        if request.exclusive == true, target.info != nil { throw POSIXError(.EEXIST) }
                        try target.install(from: item.parent, name: item.name)
                    }
                case "unlink", "rmdir":
                    guard !path.isEmpty else { throw POSIXError(.EBUSY) }
                    let folder = try item.require().isFolder
                    guard folder == (request.op == "rmdir") else {
                        throw POSIXError(folder ? .EISDIR : .ENOTDIR)
                    }
                    try checked(unlinkat(item.parent, item.name, folder ? AT_REMOVEDIR : 0))
                case "chmod":
                    guard let mode = request.mode else { throw POSIXError(.EINVAL) }
                    let fd = try item.openFile()
                    defer { close(fd) }
                    try checked(fchmod(fd, permissions(mode)))
                default:
                    throw POSIXError(.ENOSYS)
                }
                return Data(#"{"value":null}"#.utf8)
            }
        } catch let error as POSIXError {
            return try failure(error.code)
        } catch is DecodingError {
            return try failure(.EINVAL)
        } catch is CancellationError {
            return try failure(.ECANCELED)
        } catch {
            return try failure(.EIO)
        }
    }

    // One private staging slot per scope, never visible in the virtual tree. A
    // crash before rename leaves the prior contents in place and a discardable
    // pending file. Never truncate a caller's destination or an existing link.
    private func replace(_ item: Entry, scope: String, data: Data, mode: mode_t) throws {
        let pending = ".\(scope).pending"
        let stale = try Entry(base, pending)
        if let info = stale.info {
            guard !info.isFolder else { throw POSIXError(.EISDIR) }
            try checked(unlinkat(base, pending, 0))
        }
        var fd = try checked(openat(base, pending, O_WRONLY | O_CLOEXEC | O_NOFOLLOW | O_CREAT | O_EXCL, 0o600))
        var installed = false
        defer {
            if fd >= 0 { close(fd) }
            if !installed { unlinkat(base, pending, 0) }
        }
        try data.withUnsafeBytes { bytes in
            var offset = 0
            while offset < bytes.count {
                try Task.checkCancellation()
                let count = Darwin.write(fd, bytes.baseAddress!.advanced(by: offset),
                                         min(bytes.count - offset, 1 << 20))
                if count < 0 && errno == EINTR { continue }
                if count < 0 { throw systemError() }
                guard count > 0 else { throw POSIXError(.EIO) }
                offset += count
            }
        }
        try checked(fchmod(fd, permissions(mode)))
        try checked(fsync(fd))
        let result = close(fd)
        fd = -1
        try checked(result)
        try Task.checkCancellation()
        try item.install(from: base, name: pending)
        installed = true
    }
}

// All repository lookups use one literal component relative to a pinned parent.
// Split bytes, not grapheme clusters. A combining mark can join a slash in Swift.
private func components(_ path: String) throws -> [String] {
    guard path.utf8.first == 47 else { throw POSIXError(.EINVAL) }
    if path.utf8.count == 1 { return [] }
    guard path.utf8.count <= 4096 else { throw POSIXError(.ENAMETOOLONG) }
    return try path.utf8.dropFirst().split(separator: 47, omittingEmptySubsequences: false).map { bytes in
        let name = String(decoding: bytes, as: UTF8.self)
        try validate(name)
        return name
    }
}

private func validate(_ name: String) throws {
    guard name.utf8.count <= 255 else { throw POSIXError(.ENAMETOOLONG) }
    guard !name.isEmpty, name != ".", name != "..",
          !name.utf8.contains(0), !name.utf8.contains(92) else { throw POSIXError(.EINVAL) }
    if name == ".git" { return }
    let folded = name.precomposedStringWithCompatibilityMapping.lowercased()
    let visible = String(folded.unicodeScalars.filter { !$0.properties.isDefaultIgnorableCodePoint })
    let key = visible.replacingOccurrences(of: "[. ]+$", with: "", options: .regularExpression)
    if key == ".git" || key == "git~1" || key.hasPrefix(".git:") { throw POSIXError(.EACCES) }
}

private func withEntry<T>(_ directory: Int32, _ parts: [String], _ use: (Entry) throws -> T) throws -> T {
    var parent = directory
    defer { if parent != directory { close(parent) } }
    for part in parts.dropLast() {
        let next = try Entry(parent, part).openDirectory()
        if parent != directory { close(parent) }
        parent = next
    }
    return try use(Entry(parent, parts.last ?? "."))
}

private struct Entry {
    let parent: Int32
    let name: String
    let info: stat?

    init(_ parent: Int32, _ name: String) throws {
        self.parent = parent
        self.name = name
        var current = stat()
        if fstatat(parent, name, &current, AT_SYMLINK_NOFOLLOW) < 0 {
            guard errno == ENOENT else { throw systemError() }
            info = nil
            return
        }
        try current.validateType()
        if name != "." { try exactName(parent, name) }
        info = current
    }

    @discardableResult
    func require() throws -> stat {
        guard let info else { throw POSIXError(.ENOENT) }
        return info
    }

    func openDirectory(create: Bool = false) throws -> Int32 {
        if create && info == nil {
            try checked(mkdirat(parent, name, 0o700))
            return try Entry(parent, name).openDirectory()
        }
        guard try require().isFolder else { throw POSIXError(.ENOTDIR) }
        return try openVerified(flags: O_DIRECTORY)
    }

    func openFile() throws -> Int32 {
        guard try !require().isFolder else { throw POSIXError(.EISDIR) }
        return try openVerified(flags: O_NONBLOCK)
    }

    private func openVerified(flags: Int32) throws -> Int32 {
        let expected = try require()
        let fd = try checked(openat(parent, name, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | flags))
        do {
            var opened = stat()
            try checked(fstat(fd, &opened))
            try opened.validateType()
            guard opened.st_dev == expected.st_dev, opened.st_ino == expected.st_ino
            else { throw POSIXError(.EAGAIN) }
            return fd
        } catch {
            close(fd)
            throw error
        }
    }

    func install(from source: Int32, name sourceName: String) throws {
        let flags = info == nil ? UInt32(RENAME_EXCL) : 0
        try checked(renameatx_np(source, sourceName, parent, name, flags))
    }

    func names() throws -> [String] {
        let fd = try openDirectory()
        guard let stream = fdopendir(fd) else {
            let error = systemError()
            close(fd)
            throw error
        }
        defer { closedir(stream) }
        var result: [String] = []
        while true {
            errno = 0
            guard let entry = readdir(stream) else {
                if errno != 0 { throw systemError() }
                return result
            }
            let count = Int(entry.pointee.d_namlen)
            guard let child = withUnsafeBytes(of: &entry.pointee.d_name, {
                String(bytes: $0.prefix(count), encoding: .utf8)
            }) else { throw POSIXError(.EILSEQ) }
            if child == "." || child == ".." { continue }
            try validate(child)
            result.append(child)
        }
    }

    // Encode directly into the response. Only the last block may need padding.
    func read(offset: Int, length: Int?) throws -> Data {
        let fd = try openFile()
        defer { close(fd) }
        let size = Int(try require().st_size)
        let count = min(length ?? size, max(0, size - offset))
        guard count <= (384 << 20) - 32 else { throw POSIXError(.EFBIG) }
        var response = Data(capacity: 12 + ((count + 2) / 3) * 4)
        response.append(contentsOf: "{\"value\":\"".utf8)
        var block = Data(count: min(count, 192 * 1024))
        var position = 0
        while position < count {
            try Task.checkCancellation()
            let bytes = min(count - position, block.count)
            try block.withUnsafeMutableBytes { buffer in
                var filled = 0
                while filled < bytes {
                    let n = pread(fd, buffer.baseAddress!.advanced(by: filled), bytes - filled,
                                  off_t(offset + position + filled))
                    if n < 0 && errno == EINTR { continue }
                    if n < 0 { throw systemError() }
                    guard n > 0 else { throw POSIXError(.EIO) }
                    filled += n
                }
            }
            response.append(block.prefix(bytes).base64EncodedData())
            position += bytes
        }
        response.append(contentsOf: "\"}".utf8)
        return response
    }
}

private extension stat {
    var isFolder: Bool { st_mode & S_IFMT == S_IFDIR }

    func validateType() throws {
        switch st_mode & S_IFMT {
        case S_IFDIR: break
        case S_IFREG:
            guard st_nlink == 1 else { throw POSIXError(.EMLINK) }
        case S_IFLNK: throw POSIXError(.ELOOP)
        default: throw POSIXError(.EACCES)
        }
    }
}

// APFS can resolve a different case or normalization to an existing entry.
// Query its stored name without following links or scanning the whole directory.
private func exactName(_ parent: Int32, _ name: String) throws {
    var attributes = attrlist()
    attributes.bitmapcount = UInt16(ATTR_BIT_MAP_COUNT)
    attributes.commonattr = attrgroup_t(ATTR_CMN_NAME)
    try withUnsafeTemporaryAllocation(byteCount: 2048, alignment: 4) { buffer in
        try checked(getattrlistat(parent, name, &attributes, buffer.baseAddress, buffer.count, UInt(FSOPT_NOFOLLOW)))
        let total = Int(buffer.load(as: UInt32.self))
        let reference = buffer.load(fromByteOffset: 4, as: attrreference_t.self)
        let start = 4 + Int(reference.attr_dataoffset)
        let end = start + Int(reference.attr_length)
        guard total <= buffer.count, start >= 12, end > start, end <= total,
              buffer[start..<(end - 1)].elementsEqual(name.utf8)
        else { throw POSIXError(.EEXIST) }
    }
}

private func openStorage(_ root: URL) throws -> Int32 {
    guard root.isFileURL, root.path.hasPrefix("/"), root.path != "/", !root.path.utf8.contains(0)
    else { throw POSIXError(.EINVAL) }
    // /var and /tmp are system symlinks on Apple platforms. Do not resolve
    // user-controlled links while opening or creating the app's private root.
    var path = root.path
    if path.hasPrefix("/var/") || path.hasPrefix("/tmp/") { path = "/private" + path }
    let fd = try storageDirectory(path)
    do {
        var url = URL(fileURLWithPath: path, isDirectory: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
        return fd
    } catch {
        close(fd)
        throw error
    }
}

private func storageDirectory(_ path: String) throws -> Int32 {
    let fd = open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW_ANY)
    if fd >= 0 { return fd }
    guard errno == ENOENT, let slash = path.lastIndex(of: "/"), slash != path.startIndex
    else { throw systemError() }
    let parent = try storageDirectory(String(path[..<slash]))
    defer { close(parent) }
    let name = String(path[path.index(after: slash)...])
    return try Entry(parent, name).openDirectory(create: true)
}

private func permissions(_ mode: mode_t) -> mode_t { mode & 0o111 == 0 ? 0o600 : 0o700 }

private func milliseconds(_ time: timespec) -> Double {
    Double(time.tv_sec) * 1000 + Double(time.tv_nsec) / 1_000_000
}

private func reply(_ value: Any) throws -> Data {
    try JSONSerialization.data(withJSONObject: ["value": value])
}

private let errorNames: [POSIXErrorCode: String] = [
    .EACCES: "EACCES", .EAGAIN: "EAGAIN", .EBADF: "EBADF", .EBUSY: "EBUSY",
    .ECANCELED: "ECANCELED", .EDQUOT: "EDQUOT", .EEXIST: "EEXIST", .EFBIG: "EFBIG",
    .EILSEQ: "EILSEQ", .EINTR: "EINTR", .EINVAL: "EINVAL", .EISDIR: "EISDIR",
    .ELOOP: "ELOOP", .EMFILE: "EMFILE", .EMLINK: "EMLINK", .ENAMETOOLONG: "ENAMETOOLONG",
    .ENFILE: "ENFILE", .ENOENT: "ENOENT", .ENOMEM: "ENOMEM", .ENOSPC: "ENOSPC",
    .ENOSYS: "ENOSYS", .ENOTDIR: "ENOTDIR", .ENOTEMPTY: "ENOTEMPTY", .ENOTSUP: "ENOTSUP",
    .EPERM: "EPERM", .EROFS: "EROFS", .EXDEV: "EXDEV"
]

private func failure(_ code: POSIXErrorCode) throws -> Data {
    let details = ["code": errorNames[code] ?? "EIO", "message": String(cString: strerror(code.rawValue))]
    return try JSONSerialization.data(withJSONObject: ["error": details])
}

@discardableResult
private func checked(_ value: Int32) throws -> Int32 {
    guard value >= 0 else { throw systemError() }
    return value
}

private func systemError() -> POSIXError {
    POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
}

extension RepositoryDisk {
    struct MediaID: Equatable, Sendable {
        let inode: UInt64
        let size: Int
        let seconds: Int
        let nanoseconds: Int
    }

    func media(scope: String, path: String, match: MediaID? = nil) throws -> (MediaID, FileHandle?) {
        guard scope.utf8.count == 64,
              scope.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
        else { throw POSIXError(.EACCES) }
        let parts = try components("/repo/" + path)
        guard !parts.contains(".git") else { throw POSIXError(.EACCES) }
        if base < 0 { base = try openStorage(root) }
        let directory = try Entry(base, scope).openDirectory()
        defer { close(directory) }
        return try withEntry(directory, parts) { item in
            let info = try item.require()
            guard !info.isFolder else { throw POSIXError(.EISDIR) }
            let id = MediaID(inode: info.st_ino, size: Int(info.st_size), seconds: info.st_mtimespec.tv_sec,
                             nanoseconds: info.st_mtimespec.tv_nsec)
            guard let match else { return (id, nil) }
            guard match == id else { throw POSIXError(.ESTALE) }
            return (id, FileHandle(fileDescriptor: try item.openFile(), closeOnDealloc: true))
        }
    }
}
