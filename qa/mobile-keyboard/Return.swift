final class PhoneFlow: XCTestCase {
    @MainActor
    private func finishEditing(_ p: Phone, useReturn: Bool = false) {
        let keyboard = p.app.keyboards.firstMatch
        if keyboard.waitForExistence(timeout: 1.5) {
            let done = p.wait(useReturn ? keyboard.buttons["Done"].firstMatch :
                              p.app.buttons["Done"].firstMatch, "Finish typing")
            XCTAssertTrue(done.wait(for: \.isHittable, toEqual: true, timeout: 4))
            done.tap()
            if !keyboard.waitForNonExistence(timeout: 8) {
                p.capture("Keyboard still active")
                XCTFail("Done must leave the user in the same screen without the keyboard")
            }
        }
    }

    @MainActor
    func testAChannel() throws {
        let p = Phone(self)
        try p.launch()
        p.exact("Add a workspace channel")
        p.native("Create a channel")
        let create = p.wait(p.app.navigationBars.buttons["mobile.action"], "Create channel")
        let name = p.wait(p.web.textFields["Channel name"].firstMatch, "Channel name")
        finishEditing(p)
        XCTAssertFalse(create.isEnabled)
        p.capture("07-new-channel")
        name.tap()
        name.typeText("announcements")
        finishEditing(p)
        XCTAssertTrue(create.isEnabled)
        create.tap()
        p.text("A channel with this name already exists.")
        finishEditing(p)
        XCTAssertEqual(name.value as? String, "announcements")
        p.capture("channel-duplicate")
        name.coordinate(withNormalizedOffset: CGVector(dx: 0.88, dy: 0.5)).tap()
        p.wait(p.app.keyboards.firstMatch, "Correct the duplicate")
        name.typeText("-on-tour")
        XCTAssertEqual(name.value as? String, "announcements-on-tour")
        finishEditing(p)
        create.tap()
        _ = p.composer()
        p.back()
        p.wait(p.button("announcements-on-tour"), "New channel after correcting a duplicate")
    }

    @MainActor
    func testBGroup() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Messages")
        p.native("mobile.action.0")
        _ = p.personChoice("Mina Kim")
        finishEditing(p, useReturn: true)
        p.capture("12-compose-dm")
        p.personChoice("Anna Park").tap()
        p.wait(p.button("Remove Anna"), "Selected recipient")
        finishEditing(p, useReturn: true)
        p.capture("121-compose-one")
        p.personChoice("Mina Kim").tap()
        let next = p.wait(p.web.buttons["Next"].firstMatch, "Review this pair")
        finishEditing(p, useReturn: true)
        p.capture("13-compose-group")
        next.tap()
        p.wait(p.button("Open Launch team"), "An existing group")
        let name = p.wait(p.web.textFields["New group name"].firstMatch,"New group name")
        name.tap()
        name.typeText("Separate meeting")
        finishEditing(p, useReturn: true)
        p.capture("group-proposal")
        p.tap("Open Launch team")
        _ = p.composer()
        p.back()
        p.wait(p.button("Launch team"),"Opened the existing conversation")
        XCTAssertFalse(p.button("Separate meeting").exists)
    }

    @MainActor
    func testCReply() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        let editor = p.composer()
        editor.tap()
        editor.typeText("Please confirm the changes.")
        p.mirror(enabled: true)
        finishEditing(p)
        p.waitForDraft("Please confirm the changes.")
        p.capture("47-also-send")
        p.mirror(enabled: false)
        p.exact("Send")
        p.text("Please confirm the changes.")
        editor.tap()
        editor.typeText("Sounds good. I’ll pair with @")
        p.wait(p.button("Mina Kim"), "People suggestions")
        editor.typeText("m tomorrow.\nWe can look at the table together.\nThe first column should stay visible.")
        p.toggle("Formatting", enabled: true)
        finishEditing(p)
        p.capture("49-formatting")
        p.toggle("Formatting", enabled: false)
        p.toggle("Issue", enabled: true)
        p.wait(p.button("Send as issue"), "Issue action")
        finishEditing(p)
        p.capture("50-issue-settings")
        p.toggle("Issue", enabled: false)
        finishEditing(p)
        p.exact("Attach")
        p.wait(p.app.buttons["Link a project file"].firstMatch, "File menu")
        p.capture("43-attach")
        p.menu("Link a project file")
        p.wait(p.button("README.md"), "An unsent draft can link a file")
        p.capture("44-file-picker")
        p.close()
        p.waitForDraft("first column should stay visible.")
    }
}
