final class PhoneFlow: XCTestCase {
    @MainActor
    func testAProfile() throws {
        let p = Phone(self)
        try p.launch()
        p.native("mobile.workspace")
        p.native("Settings")
        p.tap("Edit profile,")
        let name = p.wait(p.web.textFields["Name"].firstMatch, "Name")
        name.tap()
        p.wait(p.app.keyboards.firstMatch, "Name keyboard")
        p.capture("123-name-edit")
        p.exact("Add photo")
        _ = p.menuAction("Choose from library")
        p.capture("117-profile-photo-picker")
    }

    @MainActor
    func testBDirect() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Messages")
        p.wait(p.button("Anna Park"), "Messages")
        p.native("mobile.action.0")
        _ = p.personChoice("Mina Kim")
        p.personChoice("Anna Park").tap()
        p.wait(p.button("Remove Anna"), "Selected recipient")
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
        let field = p.composer()
        field.tap()
        p.wait(p.app.keyboards.firstMatch, "Keyboard")
        field.typeText("Ready to share the preview?")
        p.waitForDraft("Ready to share the preview?")
        p.capture("122-dm-typing")
        p.app.terminate()
        try p.launch()
        p.tab("Messages")
        p.tap("Anna Park")
        p.text("Are we ready for the review?")
        p.waitForDraft("Ready to share the preview?")
        p.capture("128-reply-after-navigation")
    }

    @MainActor
    func testDEmoji() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        p.exact("Add reaction")
        p.wait(p.web.searchFields.firstMatch,"Reaction search")
        p.capture("35-emoji")
        let field = p.wait(p.web.searchFields.firstMatch,"Search")
        field.tap()
        p.wait(p.app.keyboards.firstMatch, "Keyboard")
        p.capture("reaction-keyboard")
        field.typeText("heart")
        p.capture("118-emoji-filter")
    }

    @MainActor
    func testEPreventUnintendedShare() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        let input = p.composer()
        input.tap()
        p.wait(p.app.keyboards.firstMatch, "Keyboard")
        input.typeText("Please check the delivery date.")
        p.mirror(enabled: true)
        p.tap("Send to thread and")
        p.text("Please check the delivery date.")
        p.capture("115-mirror-result")
        let second = p.composer()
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
        p.browse()
        p.tap("# announcements,")
        p.text("No threads yet")
        p.capture("124-membership")
    }

    @MainActor
    func testHMention() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        let field = p.composer()
        field.tap()
        p.wait(p.app.keyboards.firstMatch, "Keyboard")
        field.typeText("Notes for @")
        let choice = p.wait(p.button("Mina Kim, mina@example.test"), "Mina in the suggestion list")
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
        p.text("You")
        p.capture("125-emoji-people")
        p.control("🎉 1").tap()
        p.text("Anna Park")
        p.capture("reaction-other")
    }

    @MainActor
    func testJFiltersWithTwoRules() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Data")
        p.tap("Warehouse")
        p.tap("sales")
        p.tap("orders")
        _ = p.firstOrder()
        p.exact("Filter rows")
        p.wait(p.button("Remove filter 1"), "First rule")
        p.capture("71-filter")
        p.exact("Add filter")
        p.wait(p.button("Remove filter 2"), "Second rule")
        p.capture("filter-second")
        p.tap("Remove filter 1")
        XCTAssertTrue(p.button("Remove filter 2").waitForNonExistence(timeout: 5))
        p.wait(p.button("Remove filter 1"), "Remaining rule")
        p.capture("filter-renumbered")
    }

    @MainActor
    func testKReadAttribution() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        p.more()
        p.menuAction("View context").tap()
        p.text("No earlier messages")
        p.capture("34-context")
        p.control("Body").tap()
        p.text("Kicking off the mobile pass")
        p.text("Anna Park")
        p.capture("context-body-original")
        p.control("Replies").tap()
        p.text("I’ll check the numbers.")
        p.capture("context-original-replies")
    }
}
