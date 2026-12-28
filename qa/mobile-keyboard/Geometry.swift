final class PhoneFlow: XCTestCase {
    @MainActor
    func testSystemMenuAttachmentGeometry() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        let keyboard = p.app.keyboards.firstMatch
        let editor = p.composer()
        editor.tap()
        p.wait(keyboard, "Activate the keyboard")
        editor.typeText("Confirm delivery dates")
        p.mirror(enabled: true)
        p.waitForDraft("Confirm delivery dates")
        func measure(_ trial: Int) {
            let plus = p.wait(p.web.buttons["Attach"].firstMatch, "Attach button")
            let source = plus.frame
            plus.tap()
            let file = p.wait(p.app.buttons["Link a project file"].firstMatch, "Project file action")
            let photo = p.wait(p.app.buttons["Photo library"].firstMatch, "Photo library action")
            let geometry = p.app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Attach ")).firstMatch
            print("Menu coordinates", trial, geometry.exists ? geometry.label : "-", source, photo.frame, file.frame, keyboard.exists ? keyboard.frame : .zero)
            p.capture("placement-\(trial)")
            p.app.coordinate(withNormalizedOffset: CGVector(dx: 0.91, dy: 0.15)).tap()
            XCTAssertTrue(file.waitForNonExistence(timeout: 6))
            p.waitForDraft("Confirm delivery dates")
        }
        for trial in 0..<8 {
            if !keyboard.exists { editor.tap(); p.wait(keyboard, "Editing again") }
            measure(trial)
        }
        if keyboard.exists {
            p.wait(p.app.buttons["Done"].firstMatch, "Dismiss keyboard").tap()
            XCTAssertTrue(keyboard.waitForNonExistence(timeout: 8))
        }
        for trial in 8..<12 { measure(trial) }
    }
}
