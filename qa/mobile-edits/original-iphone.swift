final class PhoneFlow: XCTestCase {
    @MainActor
    func testTwoEdits() throws {
        let p=Phone(self)
        try p.launch()
        p.thread()
        let initial="The latest review date is in progress."
        p.text(initial)
        let composer = p.wait(p.web.textViews.firstMatch, "Reply field")
        let draft="Keep this draft."
        composer.tap()
        p.wait(p.app.keyboards.firstMatch,"Reply keyboard")
        composer.typeText(draft)
        RunLoop.current.run(until:Date(timeIntervalSinceNow:1.8))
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
        RunLoop.current.run(until:Date(timeIntervalSinceNow:5.7))
        p.capture("140-live-edits")
        let last=p.web.staticTexts.matching(NSPredicate(format:"label CONTAINS %@","Confirmed for 17 June.")).firstMatch
        print("EDIT_OUTPUT",last.exists,composer.value as? String == draft,p.app.keyboards.firstMatch.exists)
        XCTAssertEqual(composer.value as? String,draft)
    }
}
