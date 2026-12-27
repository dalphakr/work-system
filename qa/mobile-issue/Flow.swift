final class PhoneFlow: XCTestCase {
    @MainActor
    func testNewPullBetweenOpeningAndSaving() throws {
        let p = Phone(self)
        let env = ProcessInfo.processInfo.environment
        let kind = try XCTUnwrap(env["MOBILE_ISSUE_KIND"])
        let note = try XCTUnwrap(env["MOBILE_ISSUE_DRAFT"])
        let choice = try XCTUnwrap(["files":"Need review","data":"Closed","mixed":"Completed"][kind])
        try p.launch()
        if kind == "files" {
            p.tab("mobile.tab.files")
            p.wait(p.button("Dashboard"),"Project in Files")
            p.tab("mobile.tab.home")
        }
        if kind == "mixed" {
            p.tap("My issues")
            p.tap("Redesign the client dashboard")
            p.text("The table can stay above")
        } else {
            p.thread()
        }
        var field = p.web.textViews.firstMatch
        if !field.waitForExistence(timeout:3) {
            field = p.web.descendants(matching:.any).matching(NSPredicate(format:"label BEGINSWITH %@", "Reply")).firstMatch
        }
        p.wait(field,"Thread reply field").tap()
        p.wait(p.app.keyboards.firstMatch, "Reply keyboard")
        field.typeText(note)
        let done = p.app.buttons["Done"].firstMatch
        if done.exists && done.isHittable {
            done.tap()
        } else {
            p.text("The table can stay above").tap()
        }
        if kind == "data" {
            p.more()
            p.native("Edit issue")
        } else {
            p.tap("Redesign the client dashboard")
        }
        let save = p.wait(p.web.buttons["Save"].firstMatch,"Save changed properties")
        func selection(_ label:String,_ value:String) -> XCUIElement {
            p.web.descendants(matching:.any).matching(NSPredicate(
                format:"(label CONTAINS[c] %@ AND value == %@) OR (value == %@ AND elementType == %d)",
                label, value, value, XCUIElement.ElementType.popUpButton.rawValue
            )).firstMatch
        }
        func choose(_ label:String, _ old:String, _ new:String) {
            p.wait(selection(label,old),label+" selection").tap()
            let wheel = p.app.pickerWheels.firstMatch
            let option = p.app.descendants(matching:.any).matching(NSPredicate(format:"label == %@",new)).firstMatch
            if wheel.waitForExistence(timeout:1) {
                wheel.adjust(toPickerWheelValue:new)
                p.native("Done")
            } else {
                p.wait(option,new).tap()
            }
            p.wait(selection(label,new),"Selected "+new)
        }
        choose("Status","To do",choice)
        save.tap()
        p.text("on desktop")
        p.text("Nothing was saved.")
        XCTAssertFalse(save.isEnabled)
        XCTAssertTrue(selection("Status",choice).exists)
        try recordRefusal()
        if kind == "mixed" {
            XCUIDevice.shared.press(.home)
            _=p.app.wait(for:.runningBackground,timeout:4)
            p.app.activate()
            p.text("Nothing was saved.")
        }
        choose("Status",choice,"To do")
        choose("Priority","High","Low")
        XCTAssertTrue(save.isEnabled)
        save.tap()
        XCTAssertTrue(save.waitForNonExistence(timeout:15))
        p.wait(field,"Original editor after issue update")
        XCTAssertTrue((field.value as? String ?? "").contains(note) || field.label.contains(note))
        print("Issue-only refusal preserved both drafts:",kind)
    }
}
