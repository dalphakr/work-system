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
        let tail=p.web.staticTexts.matching(NSPredicate(format:"label CONTAINS %@","bar_chart")).firstMatch
        func visible(_ node:XCUIElement)->Bool {
            guard node.exists,let f=try? node.snapshot().frame else {return false}
            return !f.isEmpty && f.midY > 110 && f.maxY < p.app.frame.height - 85
        }
        for _ in 0..<3 {
            if visible(title) && visible(tail) {break}
            let a=p.app.coordinate(withNormalizedOffset:CGVector(dx:0.11,dy:0.74))
            let b=p.app.coordinate(withNormalizedOffset:CGVector(dx:0.11,dy:0.20))
            a.press(forDuration:0.05,thenDragTo:b,withVelocity:.default,thenHoldForDuration:0.15)
            RunLoop.current.run(until:Date(timeIntervalSinceNow:1.2))
        }
        p.capture("162-posted-report")
        XCTAssertTrue(visible(title),"The report title is in view")
        XCTAssertTrue(visible(tail),"The last directive is in view")
    }
}
