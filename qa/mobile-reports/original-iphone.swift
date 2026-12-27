final class PhoneFlow: XCTestCase {
    @MainActor
    func testVisibleReport() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Files")
        p.tap("Dashboard")
        p.tap("reports")
        p.tap("Sales by region.md")
        p.text("Sales by region")
        p.waitUntilLoaded()
        RunLoop.current.run(until:Date(timeIntervalSinceNow:1.1))
        p.capture("161-markdown-report")
        p.back()
        p.back()
        p.back()
        p.tab("Home")
        p.tap("discussion")
        p.waitUntilLoaded()
        let title = p.web.staticTexts.matching(NSPredicate(format:"label CONTAINS %@", "Sales by region")).firstMatch
        if !title.waitForExistence(timeout:3) {
            p.web.swipeUp()
        }
        p.wait(title,"Submitted report title")
        RunLoop.current.run(until:Date(timeIntervalSinceNow:0.9))
        p.capture("162-posted-report")
    }
}
