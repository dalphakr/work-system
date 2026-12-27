final class PhoneFlow: XCTestCase {
    @MainActor
    func record(_ name: String) throws {
        let server = try XCTUnwrap(ProcessInfo.processInfo.environment["MOBILE_MOTION"])
        guard server.hasPrefix("http://127.0.0.1:") else { throw URLError(.badURL) }
        let url = try XCTUnwrap(URL(string: server + "/" + name))
        let complete = expectation(description: "Simulator recording " + name)
        URLSession.shared.dataTask(with: url) { _, response, error in
            XCTAssertNil(error)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
            complete.fulfill()
        }.resume()
        wait(for: [complete], timeout: 50)
    }

    @MainActor
    func testAPublicRead() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Data")
        let database = p.wait(p.button("Warehouse"), "Visible public database")
        print("PUBLIC_READ_ENABLED", database.isEnabled)
        p.capture("134-database-reader")
        // This driver is pinned to the original build. The public rows were
        // unreachable even when the server granted read access.
        XCTAssertFalse(database.isEnabled)
        if !database.label.contains("Join on desktop to view") { p.text("Join on desktop to view") }
    }

    @MainActor
    private func player(_ p: Phone, at point: CGVector, movie: Bool) throws {
        let label = movie ? "Video" : "Audio"
        try record(movie ? "return" : "open")
        defer { try? record("stop") }
        let app = p.app
        let buttons = app.buttons.matching(NSPredicate(
            format: "label IN %@", ["Play", "Play video", "Play Video", "Play audio", "Start Playback"]
        )).firstMatch
        print("PLAYER_READY",label,p.web.debugDescription.suffix(4500))
        if buttons.exists && buttons.isHittable {
            buttons.tap()
        } else {
            app.coordinate(withNormalizedOffset: point).tap()
        }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: movie ? 0.35 : 2.30))
        p.capture(movie ? "138-video-play" : "136-audio-play")
        print("PLAYER_ACTIVE",label,p.web.debugDescription.suffix(4500))
        if movie {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 3.4))
            p.capture("139-video-end")
        } else {
            p.more()
            p.native("Reload")
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 2.1))
            p.capture("137-audio-play-refresh")
            print("PLAYER_RELOAD",p.web.debugDescription.suffix(4200))
        }
    }

    @MainActor
    func testBStream() throws {
        let p = Phone(self)
        try p.launch()
        p.assets()
        p.tap("Long recording.wav")
        let ready = p.app.navigationBars.buttons["mobile.action"].firstMatch
        guard ready.waitForExistence(timeout:130),
              ready.wait(for:\.isEnabled, toEqual:true, timeout:65) else {
            p.capture("missing-long-recording")
            XCTFail("Recording is unavailable.")
            return
        }
        p.text("Long recording.wav")
        RunLoop.current.run(until:Date(timeIntervalSinceNow:1.0))
        try player(p,at: CGVector(dx:0.093,dy:0.597),movie:false)
        p.back()
        p.wait(p.button("Campaign.pdf"),"File list after recording")
    }

    @MainActor
    func testCSilentMovie() throws {
        let p = Phone(self)
        try p.launch()
        p.assets()
        p.tap("intro.mp4")
        let ready=p.app.navigationBars.buttons["mobile.action"].firstMatch
        p.wait(ready,"Video actions")
        XCTAssertTrue(ready.wait(for:\.isEnabled, toEqual:true, timeout:25))
        RunLoop.current.run(until:Date(timeIntervalSinceNow:1.2))
        p.capture("intro-video-ready")
        try player(p,at: CGVector(dx:0.5,dy:0.547),movie:true)
        p.back()
        p.wait(p.button("Campaign.pdf"),"File list after playback")
    }
}
