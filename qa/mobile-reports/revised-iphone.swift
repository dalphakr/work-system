final class PhoneFlow: XCTestCase {
    @MainActor
    func testVisibleReport() throws {
        let p = Phone(self)
        try p.launch()
        func inspectOrders(_ key: String, _ city: String, posted: Bool) {
            let area = p.wait(p.web.buttons["orders actions"].firstMatch, "Orders chart")
            let frame = area.frame.intersection(p.web.frame.insetBy(dx: 12, dy: 95))
            guard !frame.isEmpty && frame.height > 18 else {
                p.capture(key + "-offscreen")
                XCTFail("No part of the chart can be held")
                return
            }
            let point = p.app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
                .withOffset(CGVector(dx: frame.midX, dy: frame.midY))
            point.press(forDuration: 1.0)
            let show = p.menuAction("View query")
            _ = p.menuAction("Refresh")
            p.capture(key + "-menu")
            show.tap()
            p.text("SQL")
            let content = p.web.descendants(matching: .any)
            let cityCell = content.matching(NSPredicate(format: "label == %@", city)).firstMatch
            p.wait(cityCell, "Filtered order result for " + city)
            p.capture(key + "-result")
            let heading = content.matching(NSPredicate(format: "label CONTAINS %@", "1 row")).firstMatch
            if !heading.exists {
                let one = content.matching(NSPredicate(format: "label == %@", "1")).firstMatch
                let row = content.matching(NSPredicate(format: "label BEGINSWITH %@", "row")).firstMatch
                let amount = p.wait(one, "Result count").frame
                let units = p.wait(row, "Result units").frame
                XCTAssertEqual(amount.midY, units.midY, accuracy:3)
                XCTAssertLessThan(amount.minX, units.minX)
            }
            XCTAssertTrue(content.matching(NSPredicate(format:"label CONTAINS[c] %@ OR label CONTAINS[c] %@", "just now", "min")).firstMatch.exists, "Result includes its returned timestamp")
            if posted { p.close() } else { p.back() }
            _ = p.control("market, " + city)
            p.waitUntilLoaded()
        }
        p.tab("Files")
        p.tap("Dashboard")
        p.tap("reports")
        p.tap("Sales by region.md")
        p.text("Sales by region")
        let first = p.control("market, Seoul")
        p.waitUntilLoaded()
        p.capture("161-markdown-report")
        // Use the actual rectangle for the chart, even when its accessibility
        // label is wrapped by WebKit in another group.
        let chart = p.wait(p.web.buttons["orders actions"].firstMatch, "Market chart actions")
        let band = chart.frame.intersection(p.web.frame.insetBy(dx: 12, dy: 86))
        XCTAssertGreaterThan(band.height, 24)
        let point = p.app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
            .withOffset(CGVector(dx: band.midX, dy: band.midY))
        point.tap()
        p.wait(p.web.descendants(matching:.any).matching(NSPredicate(
            format:"label CONTAINS[c] %@", "Seoul revenue")).firstMatch, "Seoul and its plotted measure")
        p.capture("market-with-amount")
        point.tap()
        first.tap()
        p.menu("Busan")
        p.control("market, Busan")
        p.waitUntilLoaded()
        p.capture("161-markdown-filtered")
        inspectOrders("file-orders", "Busan", posted: false)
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
        inspectOrders("thread-orders", "Seoul", posted: true)
        XCTAssertTrue(visible(selector), "Closing query details preserves the discussion position")
    }
}
