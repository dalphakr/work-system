final class PhoneFlow: XCTestCase {
    @MainActor
    func testTextPreferenceDuringReading() throws {
        let p = Phone(self)
        try p.launch()
        p.discussion()
        p.text("Kicking off the mobile pass").tap()
        let file = p.wait(p.button("검토요청.md"), "Full report name before resizing")
        p.wait(p.button("Verify the revised amounts"), "Completed issue title")
        // Start with the actual reply in view instead of the unread marker.
        func scrollToLatest() {
            let point = p.web.coordinate(withNormalizedOffset: CGVector(dx: 0.76, dy: 0.73))
            point.press(forDuration: 0.1, thenDragTo: p.web.coordinate(withNormalizedOffset: CGVector(dx:0.76,dy:0.27)))
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.65))
        }
        scrollToLatest()
        p.capture("before-text-change")
        file.tap()
        p.text("The full report follows the latest project budget.")
        p.capture("received-open")
        p.back()
        p.tap("Campaign.pdf")
        p.wait(p.button("Go to page"), "PDF in the same thread")
        p.waitUntilLoaded()
        p.capture("budget-start")
        scrollToLatest()
        p.wait(p.button("Page 2 of 2"), "Settled page count")
        p.capture("budget-page")
        p.back()
        p.wait(file, "Return to the original attachment")
        let before = file.frame.height
        try p.checkpoint("large", timeout: 35)
        let larger = p.wait(p.button("검토요청.md"), "Full report name after resizing")
        let limit = Date(timeIntervalSinceNow: 15)
        while Date() < limit && larger.frame.height <= before + 20 {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.25))
        }
        scrollToLatest()
        p.capture("after-text-change")
        print("Report card heights",before,larger.frame.height)
        XCTAssertGreaterThan(larger.frame.height,before+20)
        larger.tap()
        p.text("The full report follows the latest project budget.")
        p.capture("read-larger")
        p.back()
        p.wait(p.button("검토요청.md"), "Back to the same card")
        let editor = p.composer()
        editor.tap()
        p.wait(p.app.keyboards.firstMatch, "New draft")
        editor.typeText("Unsaved copy")
        p.waitForDraft("Unsaved copy")
        p.capture("draft-larger")
    }
}
