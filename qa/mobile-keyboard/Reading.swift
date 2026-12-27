final class PhoneFlow: XCTestCase {
    @MainActor
    func testAProfile() throws {
        let p = Phone(self)
        try p.launch()
        p.native("mobile.workspace")
        p.native("Settings")
        p.wait(p.web.buttons["Upload photo"].firstMatch, "Profile")
        let name = p.wait(p.web.textFields.firstMatch, "Name")
        name.tap()
        p.wait(p.app.keyboards.firstMatch, "Name keyboard")
        p.capture("123-name-edit")
        let picker = p.wait(p.web.buttons["Upload photo"].firstMatch, "Photo control")
        // The initial interface maps the accessible file input to a 2 pt
        // rect in the middle of the visible label. Tap that label directly.
        let center = picker.frame
        p.app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0)).withOffset(
            CGVector(dx: center.midX, dy: center.midY)
        ).tap()
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.9))
        p.capture("117-profile-photo-picker")
    }

    @MainActor
    func testBDirect() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Messages")
        p.wait(p.button("Anna Park"), "Messages")
        p.exact("New message")
        p.wait(p.button("Mina Kim"), "People")
        p.tap("Anna Park")
        p.capture("121-compose-one")
        p.back()
        p.tap("Anna Park")
        p.text("Are we ready for the review?")
        p.more()
        p.capture("120-dm-actions")
    }

    @MainActor
    func testCDirectDraft() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Messages")
        p.tap("Anna Park")
        p.text("Are we ready for the review?")
        let field = p.wait(p.web.textViews.firstMatch, "Direct message")
        field.tap()
        p.wait(p.app.keyboards.firstMatch, "Keyboard")
        field.typeText("Ready to share the preview?")
        p.capture("122-dm-typing")
        p.app.terminate()
        try p.launch()
        p.tab("Messages")
        p.tap("Anna Park")
        p.text("Are we ready for the review?")
        p.capture("128-reply-after-navigation")
    }

    @MainActor
    func testDEmoji() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        p.exact("Add reaction")
        let field = p.wait(p.web.searchFields.firstMatch,"Search")
        field.tap()
        p.wait(p.app.keyboards.firstMatch, "Keyboard")
        field.typeText("heart")
        p.capture("118-emoji-filter")
    }

    @MainActor
    func testEPreventUnintendedShare() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        let input = p.wait(p.web.textViews.firstMatch, "Reply")
        input.tap()
        p.wait(p.app.keyboards.firstMatch, "Keyboard")
        input.typeText("Please check the delivery date.")
        p.toggle("Send to channel", enabled: true)
        p.exact("Send")
        p.text("Please check the delivery date.")
        p.capture("115-mirror-result")
        let second = p.wait(p.web.textViews.firstMatch, "Second reply")
        second.tap()
        p.wait(p.app.keyboards.firstMatch, "Second keyboard")
        second.typeText("I will check the numbers here.")
        p.capture("113-next-reply")
        p.exact("Send")
        p.text("I will check the numbers here.")
        p.back()
        p.text("Please check the delivery date.")
        p.capture("127-mirror-recipient")
    }

    @MainActor
    func testFShare() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        p.more()
        p.native("Share")
        p.tap("Mina Kim")
        let note = p.wait(p.web.textViews.matching(NSPredicate(format:"label CONTAINS[c] %@", "Message")).firstMatch,"Message")
        note.tap()
        p.wait(p.app.keyboards.firstMatch,"Share keyboard")
        note.typeText("Can you check this?")
        p.capture("119-share-keyboard")
    }

    @MainActor
    func testGMembership() throws {
        let p = Phone(self)
        try p.launch()
        p.tap("Browse channels")
        p.tap("announcements")
        p.text("Start the conversation.")
        p.capture("124-membership")
    }

    @MainActor
    func testHMention() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        let field = p.wait(p.web.textViews.firstMatch, "Compose a reply")
        field.tap()
        p.wait(p.app.keyboards.firstMatch, "Keyboard")
        field.typeText("Notes for @")
        let choice = p.wait(p.button("mina@example.test"), "Mina in the suggestion list")
        p.capture("116-member-options")
        choice.tap()
        p.capture("116-member-insert")
    }

    @MainActor
    func testILongPress() throws {
        let p = Phone(self)
        try p.launch()
        p.discussion()
        p.text("Kicking off the mobile pass").press(forDuration: 1)
        p.wait(p.app.buttons["Copy link"].firstMatch, "Message menu")
        p.capture("126-message-long-press")
        p.native("Copy link")
        p.wait(p.web.switches["👍 1"].firstMatch, "Thumbs up").press(forDuration: 1)
        p.capture("125-emoji-people")
    }
}
