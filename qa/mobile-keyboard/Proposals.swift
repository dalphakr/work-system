final class PhoneFlow: XCTestCase {
    @MainActor
    func testDataReviewOnPhone() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        let title = p.wait(p.web.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS %@", "Update the June campaign")
        ).firstMatch, "The current data proposal")
        title.tap()
        p.control("Warehouse")
        let spoken = [
            "marketing, schema, structure changed",
            "orders, table, sales, structure changed",
            "customers, entity, sales, definition changed",
            "Monthly revenue, metric view, definition changed"
        ]
        p.capture("proposal-opened")
        for label in spoken {
            let row = p.control(label)
            print("Proposal accessibility", row.label)
            XCTAssertEqual(row.label, label)
        }
        p.capture("proposal-types")
        p.back()
        p.text("The table can stay above")
    }
}
