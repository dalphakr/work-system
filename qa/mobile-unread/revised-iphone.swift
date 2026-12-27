final class PhoneFlow: XCTestCase {
    @MainActor
    func testReceiveUnreadChanges() throws {
        let p = Phone(self)
        let env = ProcessInfo.processInfo.environment
        let steps = try XCTUnwrap(env["MOBILE_UNREAD_FLOW"]).components(separatedBy:",")
        let server = try XCTUnwrap(env["MOBILE_UNREAD_URL"])
        guard server.hasPrefix("http://127.0.0.1:") else {throw URLError(.badURL)}
        try p.launch()
        p.tab("Files")
        p.wait(p.button("Dashboard"),"Files loaded")
        p.waitUntilLoaded()
        for step in steps {
            let url = try XCTUnwrap(URL(string:server+step))
            var request=URLRequest(url:url)
            request.httpMethod="POST"
            let sent=expectation(description:"Check unread counters")
            URLSession.shared.dataTask(with:request) { _,response,error in
                XCTAssertNil(error)
                XCTAssertEqual((response as? HTTPURLResponse)?.statusCode,204)
                sent.fulfill()
            }.resume()
            wait(for:[sent],timeout:40)
            RunLoop.current.run(until:Date(timeIntervalSinceNow:3.1))
            p.capture(step)
            print("COUNTERS",step,p.app.tabBars.debugDescription.prefix(1400))
            XCTAssertTrue(p.app.tabBars.buttons["mobile.tab.files"].firstMatch.isSelected)
        }
    }
}
