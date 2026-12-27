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
        let first = p.control("market, Seoul")
        p.waitUntilLoaded()
        p.capture("161-markdown-report")
        first.tap()
        p.menu("Busan")
        p.control("market, Busan")
        p.waitUntilLoaded()
        p.capture("161-markdown-filtered")
        p.back()
        p.back()
        p.back()
        p.tab("Home")
        p.tap("discussion")
        let selector = p.control("market, Seoul")
        let title = p.text("Sales by region")
        p.waitUntilLoaded()
        func visible(_ node: XCUIElement) -> Bool {
            guard node.exists, let frame = try? node.snapshot().frame else { return false }
            return !frame.isEmpty && frame.minY > 110 && frame.maxY < p.app.frame.height - 85
        }
        for _ in 0..<4 {
            if visible(title) && visible(selector) && selector.frame.maxY < p.app.frame.height - 315 { break }
            let point = p.app.coordinate(withNormalizedOffset: CGVector(dx: 0.10, dy: 0.74))
            let offset = min(345, max(80, title.frame.minY - 168))
            point.press(forDuration: 0.08, thenDragTo: point.withOffset(CGVector(dx: 0, dy: -offset)),
                        withVelocity: .slow, thenHoldForDuration: 0.4)
        }
        p.capture("162-posted-report")
        XCTAssertTrue(visible(title), "The report title is in view")
        XCTAssertTrue(visible(selector), "The conversation has its own Seoul selection")
    }
}
