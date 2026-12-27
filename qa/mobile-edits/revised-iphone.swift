final class PhoneFlow: XCTestCase {
    @MainActor
    func testReopenAfterParallelEdits() throws {
        let p = Phone(self)
        try p.launch()
        p.wait(p.app.tabBars.firstMatch, "Liquid Glass navigation")
        p.capture("03-home")
        p.tab("mobile.tab.dm")
        p.wait(p.button("Anna Park"),"DM after login")
        p.tab("mobile.tab.files")
        p.wait(p.button("Dashboard"),"Project with GitHub access")
        p.capture("51-files")
        p.tab("mobile.tab.data")
        p.wait(p.button("Warehouse"),"Database root")
        p.capture("64-data")
        p.tab("mobile.tab.notes")
        RunLoop.current.run(until:Date(timeIntervalSinceNow:0.6))
        p.capture("15-activity")
        p.tab("mobile.tab.dm")
        p.wait(p.button("Anna Park"), "Direct messages")
        p.capture("11-directs")
        p.tab("mobile.tab.home")
        p.thread()
        p.text("The latest review date is in progress.")
        let fields = p.web.descendants(matching: .any).matching(NSPredicate(
            format:"label BEGINSWITH %@", "Reply"
        ))
        var composer = p.web.textViews.firstMatch
        if !composer.waitForExistence(timeout: 5) { composer = fields.firstMatch }
        p.wait(composer, "Reply field").tap()
        p.wait(p.app.keyboards.firstMatch, "Reply keyboard")
        let draft = "Keep this draft."
        composer.typeText(draft)
        RunLoop.current.run(until:Date(timeIntervalSinceNow:1.4))
        let endpoint=try XCTUnwrap(ProcessInfo.processInfo.environment["MOBILE_EDIT_URL"])
        guard endpoint.hasPrefix("http://127.0.0.1:") else { throw URLError(.badURL) }
        var request=URLRequest(url:try XCTUnwrap(URL(string:endpoint)))
        request.httpMethod="POST"
        let sent=expectation(description:"Second member edited twice")
        URLSession.shared.dataTask(with:request) { _,response,error in
            XCTAssertNil(error)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode,204)
            sent.fulfill()
        }.resume()
        wait(for:[sent],timeout:34)
        let finalText="Confirmed for 17 June."
        p.text(finalText)
        RunLoop.current.run(until:Date(timeIntervalSinceNow:3.1))
        let last=p.web.staticTexts.matching(NSPredicate(format:"label CONTAINS %@",finalText)).firstMatch
        XCTAssertTrue(last.exists)
        XCTAssertFalse(p.web.staticTexts.matching(NSPredicate(format:"label CONTAINS %@","Updated to 15 June.")).firstMatch.exists)
        XCTAssertTrue(p.app.keyboards.firstMatch.exists)
        p.capture("140-live-edits")
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(p.app.wait(for:.runningBackground,timeout:6) || p.app.state == .runningBackgroundSuspended)
        var reply = URLRequest(url:try XCTUnwrap(URL(string:endpoint+"/away")))
        reply.httpMethod="POST"
        let other=expectation(description:"Another message arrived in the background")
        URLSession.shared.dataTask(with:reply) { _,response,error in
            XCTAssertNil(error)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode,204)
            other.fulfill()
        }.resume()
        wait(for:[other],timeout:23)
        p.app.activate()
        p.text(finalText)
        p.text("The chart is available too.")
        let value = composer.value as? String ?? ""
        print("Resume after edits", value.contains(draft),p.app.keyboards.firstMatch.exists)
        if !p.button("Send").exists { composer.tap() }
        p.exact("Send")
        p.text(draft)
        p.back()
        p.text("Kicking off the mobile pass").tap()
        p.text(draft)
        p.text(finalText)
        print("A single draft sent after home was still present on re-entry.")
        p.back()
        p.back()
        p.wait(p.app.tabBars.firstMatch,"Tabs after leaving the thread")
        p.native("mobile.workspace")
        p.native("Settings")
        let dark=p.web.switches["Dark"].firstMatch
        if dark.waitForExistence(timeout:3) { dark.tap() } else { p.exact("Dark") }
        p.back()
        p.wait(p.button("discussion"), "Dark home")
        p.capture("03-home-dark")
        p.tab("mobile.tab.files")
        p.wait(p.button("Dashboard"),"Files in dark mode")
        p.capture("51-files-dark")
        p.tab("mobile.tab.home")
        p.wait(p.button("discussion"),"Restored dark mode")
    }
}
