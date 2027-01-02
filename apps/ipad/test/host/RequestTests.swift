import Foundation

// Call through the real session actor so the 17th request cannot pass its
// wait point before the test changes the workspace or releases a handler.
private extension PadSession {
    func arrive(_ signal: AsyncStream<Bool>.Continuation) async throws {
        signal.yield(true)
        try await beginRequest()
    }
}

@main enum RequestTests {
    static func main() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let session = PadSession(root:root, state:PadVault(), persist:{ _ in throw PadFailure.denied })
        let arrival = AsyncStream.makeStream(of: Bool.self)
        defer { arrival.continuation.finish() }
        var cursor = arrival.stream.makeAsyncIterator()
        for _ in 0..<16 { try await session.beginRequest() }
        let busy = await session.hasPendingRequests
        precondition(busy)
        let first = Task { try await session.arrive(arrival.continuation) }
        _ = await cursor.next()
        let cancelled = Task { try await session.arrive(arrival.continuation) }
        _ = await cursor.next()
        let next = Task { try await session.arrive(arrival.continuation) }
        _ = await cursor.next()

        cancelled.cancel()
        await session.endRequest()
        try await first.value
        await session.endRequest()
        do { try await cancelled.value; fatalError("Cancelled work was admitted") }
        catch is CancellationError {}
        try await next.value

        let stale = Task { try await session.arrive(arrival.continuation) }
        _ = await cursor.next()
        await session.stop()
        do { try await stale.value; fatalError("Old workspace work survived the switch") }
        catch is CancellationError {}
        for _ in 0..<16 { await session.endRequest() }
        for _ in 0..<16 { try await session.beginRequest() }
        for _ in 0..<16 { await session.endRequest() }
        let idle = await session.hasPendingRequests
        precondition(!idle)
        print("The iPad drains requests in order and never starts cancelled or stale work.")
    }
}
