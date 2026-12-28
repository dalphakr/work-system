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
        XCTAssertTrue(database.isEnabled)
        XCTAssertFalse(database.label.contains("Join on desktop to view"))
        XCTAssertFalse(p.web.staticTexts["Join on desktop to view"].exists)
        database.tap()
        p.tap("sales")
        p.tap("orders")
        p.exact("Row 1. id, 1001. Open details")
        p.text("Anna Park")
        p.wait(p.button("Copy id"), "Public order details")
        p.capture("135-public-row")
        p.tap("Customers")
        p.text("1001")
        p.control("Discussions")
        p.wait(p.button("Please check the delivery status."), "Public entity discussion")
        p.capture("public-customer")
        p.back()
        p.wait(p.button("Copy id"), "Return to the public order")
    }

    @MainActor
    private func player(_ p: Phone, play: XCUIElement, movie: Bool) throws {
        let label = movie ? "Video" : "Audio"
        try record(movie ? "return" : "open")
        defer { try? record("stop") }
        print("PLAYER_READY",label,p.web.debugDescription.suffix(4500))
        play.tap()
        RunLoop.current.run(until: Date(timeIntervalSinceNow: movie ? 1.15 : 2.30))
        p.capture(movie ? "138-video-play" : "136-audio-play")
        print("PLAYER_ACTIVE",label,p.web.debugDescription.suffix(4500))
        if movie {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 3.4))
            p.capture("139-video-end")
        } else {
            p.more()
            p.menu("Refresh")
            p.text("Already up to date")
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
        let ready = p.web.buttons["Play Long recording.wav"].firstMatch
        guard ready.waitForExistence(timeout:130),
              ready.wait(for:\.isEnabled, toEqual:true, timeout:65) else {
            p.capture("missing-long-recording")
            XCTFail("Recording is unavailable.")
            return
        }
        p.text("Long recording.wav")
        RunLoop.current.run(until:Date(timeIntervalSinceNow:1.0))
        try player(p, play: ready, movie: false)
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
        let play = p.wait(p.web.buttons["Play intro.mp4"].firstMatch, "Video player")
        RunLoop.current.run(until:Date(timeIntervalSinceNow:1.2))
        p.capture("intro-video-ready")
        try player(p, play: play, movie: true)
        p.back()
        p.wait(p.button("Campaign.pdf"),"File list after playback")
    }
}
