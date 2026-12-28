final class PhoneFlow: XCTestCase {
    @MainActor
    func testReplyDestinationSurvivesFormatPagerAndFilePicker() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        let keyboard = p.app.keyboards.firstMatch
        let editor = p.composer()
        let text = "Confirm delivery dates"
        editor.tap()
        p.wait(keyboard, "Type in this reply")
        editor.typeText(text)
        p.mirror(enabled: true)
        p.toggle("Formatting", enabled: true)
        p.exact("More formatting tools")
        p.wait(p.button("Back to first formatting tools"), "Second formatting page")
        p.capture("second-formatting-tools")
        p.toggle("Heading", enabled: true)
        p.waitForDraft("## " + text)
        p.exact("Back to first formatting tools")
        p.wait(p.button("More formatting tools"), "Back at the first formatting page")
        p.toggle("Formatting", enabled: false)
        p.exact("Attach")
        p.wait(p.app.buttons["Link a project file"].firstMatch,"Attachment options")
        p.capture("mirrored-attachment")
        p.menu("Link a project file")
        p.wait(p.button("README.md"), "Project file list")
        p.close()
        p.waitForDraft("## " + text)
        p.wait(p.button("Send to thread and"), "The same destinations after cancelling the picker")
        p.toggle("Issue", enabled: true)
        p.wait(p.button("Send as issue"), "The issue action is available")
        p.text("while Issue is on")
        XCTAssertFalse(p.button("Send to thread and").exists)
        p.capture("thread-only-issue")
        p.toggle("Issue", enabled: false)
        p.wait(p.button("Send to thread and"), "Restored channel selection")
        p.waitForDraft("## " + text)
        p.capture("channel-restored")
        p.toggle("Issue", enabled: true)
        p.text("while Issue is on")
        p.exact("Send as issue")
        p.text(text)
        p.capture("delivered-issue")
    }

    @MainActor
    func testSecondDraftInDarkWithAndWithoutKeyboard() throws {
        let p = Phone(self)
        try p.launch()
        p.native("mobile.workspace")
        p.native("Settings")
        p.control("Dark").tap()
        p.back()
        p.thread()
        let keyboard = p.app.keyboards.firstMatch
        let editor = p.composer()
        editor.tap()
        p.wait(keyboard, "Edit with the keyboard up")
        editor.typeText("Please book a courier.\nThe address is on page two.\nConfirm the weight first.")
        p.mirror(enabled: true)
        func checkMenu(_ name: String) {
            p.exact("Attach")
            p.wait(p.app.buttons["Link a project file"].firstMatch, "Project choice")
            p.wait(p.app.buttons["Choose files"].firstMatch, "File choice")
            p.wait(p.app.buttons["Photo library"].firstMatch, "Photo choice")
            p.capture(name)
            p.menu("Link a project file")
            p.wait(p.button("README.md"), "Project file list")
            p.close()
            p.waitForDraft("Confirm the weight first.")
            p.wait(p.button("Send to thread and"), "The destination is still checked")
        }
        checkMenu("multi-attachment-dark")
        if keyboard.waitForExistence(timeout: 2) {
            p.wait(p.app.buttons["Done"].firstMatch, "Dismiss keyboard").tap()
            XCTAssertTrue(keyboard.waitForNonExistence(timeout: 8))
        }
        checkMenu("multi-attachment-resting-dark")
        p.capture("returned-draft-dark")
    }
}
