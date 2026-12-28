final class PhoneFlow: XCTestCase {
    @MainActor
    private func handoff(_ step: String) throws {
        let endpoint = try XCTUnwrap(ProcessInfo.processInfo.environment["MOBILE_TEST_PEER"])
        guard endpoint.hasPrefix("http://127.0.0.1:") else { throw URLError(.badURL) }
        var request = URLRequest(url: try XCTUnwrap(URL(string: endpoint + "/" + step)))
        request.httpMethod = "POST"
        request.timeoutInterval = step == "grid" ? 82 : 25
        let done = expectation(description: "Peer " + step)
        URLSession.shared.dataTask(with: request) { _, response, error in
            XCTAssertNil(error)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 204)
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: step == "grid" ? 86 : 30)
    }

    @MainActor
    func testProtocol() throws {
        let p = Phone(self)
        try p.launch()
        let keyboard = p.app.keyboards.firstMatch
        if ProcessInfo.processInfo.environment["MOBILE_TEST_PEER"]?.hasSuffix("/reader") == true {
            p.tab("Data")
            p.tap("Warehouse")
            p.tap("sales")
            p.tap("orders")
            p.wait(p.app.navigationBars.buttons["mobile.action.0"].firstMatch, "Current discussion authorized")
            try handoff("grid")
            let row = p.firstOrder()
            p.capture("public-grid")
            let start = p.web.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.6))
            let end = p.web.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.6))
            start.press(forDuration: 0.12, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.28)
            p.capture("public-grid-end")
            end.press(forDuration: 0.12, thenDragTo: start, withVelocity: .slow, thenHoldForDuration: 0.28)
            p.capture("public-grid-start")
            row.tap()
            p.tap("Customers")
            p.control("Discussions")
            let opened = p.wait(p.button("Please check the delivery status."), "Readable post")
            p.capture("public-customer")
            opened.tap()
            p.text("No replies yet")
            XCTAssertFalse(p.web.textViews.firstMatch.exists)
            p.capture("read-only-discussion")
            p.back()
            p.wait(opened,"Returned to the customer")
            try handoff("private")
            p.text("Couldn't load this entity")
            XCTAssertFalse(p.web.staticTexts["Anna Park"].exists)
            XCTAssertFalse(opened.exists)
            p.capture("customer-no-access")
            p.exact("Try again")
            p.text("Couldn't load this entity")
            try handoff("public")
            if !opened.waitForExistence(timeout: 4) { p.exact("Try again") }
            p.wait(opened,"Customer linked again")
            p.capture("customer-restored")
            p.back()
            p.wait(p.button("Copy id"),"Read-only row")
            p.back()
            p.wait(row, "Orders after returning from a customer")
            p.capture("public-grid-return")
            p.back()
            p.back()
            p.back()
            p.tab("Home")
            p.thread()
            let editor = p.composer()
            editor.tap()
            p.wait(keyboard, "Write a draft on the separate thread")
            editor.typeText("Checking the budget.")
            try handoff("mention")
            p.text("Please confirm the launch budget")
            if p.web.buttons["New replies"].firstMatch.exists {
                p.web.buttons["New replies"].firstMatch.tap()
            }
            p.waitForDraft("Checking the budget.")
            p.capture("author-mentioned")
            let who = p.control("@Anna Park")
            who.tap()
            p.wait(p.button("Edit profile"),"The mention opens the current person")
            p.capture("own-name-actions")
            return
        }
        func hide() {
            if keyboard.exists {
                let done = p.app.buttons["Done"].firstMatch
                if done.exists && done.isHittable { done.tap() }
                XCTAssertTrue(keyboard.waitForNonExistence(timeout: 10))
            }
        }
        func find(_ query: String, _ row: String, _ key: String) {
            let field = p.wait(p.web.searchFields.firstMatch, "Reader filter")
            field.tap()
            p.wait(keyboard, "Filter keyboard")
            field.typeText(query)
            p.wait(p.button(row), "Filtered result")
            p.capture(key)
            hide()
            p.tap(row)
        }
        func comment(_ key: String, _ message: String) throws {
            p.native("mobile.action.0")
            p.text("No comments yet")
            p.capture(key + "-empty")
            let input = p.composer()
            input.tap()
            p.wait(keyboard,"Comment keyboard")
            input.typeText(message)
            p.waitForDraft(message)
            p.capture(key + "-typing")
            try handoff(key + "-writing")
            hide()
            p.back()
            p.native("mobile.action.0")
            p.waitForDraft(message)
            p.capture(key + "-return")
            p.composer().tap()
            p.wait(keyboard,"Restored comment")
            p.exact("Send")
            p.text(message)
            p.capture(key + "-posted")
            XCTAssertTrue(keyboard.exists,"Keep the comment keyboard for the next message")
            try handoff(key + "-committed")
            hide()
            p.back()
        }
        p.tab("Files")
        find("Dash", "Dashboard", "86-file-filter")
        p.tap("assets")
        p.tap("Campaign.pdf")
        p.wait(p.button("Go to page"),"PDF visible")
        try comment("file", "Can we share this report?")
        p.wait(p.button("Go to page"), "Return to file")
        p.back()
        p.back()
        p.back()
        p.tab("Data")
        find("Ware", "Warehouse", "87-data-filter")
        p.tap("sales")
        p.tap("orders")
        p.wait(p.app.navigationBars.buttons["mobile.action.0"].firstMatch, "Ready to comment")
        try handoff("grid")
        p.capture("table-grid")
        _ = p.firstOrder()
        try comment("table", "Which order arrived first?")
        _ = p.firstOrder()
    }
}
