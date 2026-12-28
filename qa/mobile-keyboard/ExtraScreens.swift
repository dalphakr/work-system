    @MainActor
    func testAWorkspaceActions() throws {
        let p = Phone(self)
        try p.launch()
        p.native("mobile.workspace")
        p.native("Sign out")
        let confirm = p.app.alerts["Sign out of Northwind?"].firstMatch
        p.wait(confirm.buttons["Sign out"], "Confirm sign out")
        p.capture("89-sign-out")
        confirm.buttons["Cancel"].tap()
        XCTAssertTrue(confirm.waitForNonExistence(timeout: 7))
        p.wait(p.button("Threads"), "Signed in after cancelling")
    }

    @MainActor
    func testBUnread() throws {
        let p = Phone(self)
        try p.launch()
        _ = p.activity()
        p.control("Unread").tap()
        p.wait(p.button(", unread"), "Unread activity")
        p.capture("90-activity-unread")
        p.native("mobile.action.0")
        let confirm = p.app.alerts["Mark everything as read?"].firstMatch
        p.wait(confirm.buttons["Mark all as read"], "Mark all as read")
        p.capture("91-read-all")
        confirm.buttons["Cancel"].tap()
        XCTAssertTrue(confirm.waitForNonExistence(timeout: 7))
        p.wait(p.button(", unread"), "Cancel keeps unread activity")
    }

    @MainActor
    func testCFeedActions() throws {
        let p = Phone(self)
        try p.launch()
        p.tap("Sent")
        p.waitUntilLoaded()
        p.control("Conversation: All conversations").tap()
        p.wait(p.web.searchFields.firstMatch, "Find a conversation")
        p.waitUntilLoaded()
        p.capture("92-sent-filter")
        p.back()
        p.back()
        p.tap("Later")
        p.waitUntilLoaded()
        p.control("Completed").tap()
        p.text("Nothing completed yet")
        p.capture("93-later-completed")
    }

    @MainActor
    func testDGroup() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Messages")
        p.tap("Launch team")
        _ = p.composer()
        p.waitUntilLoaded()
        p.capture("94-group")
        p.back()
        p.native("mobile.action.0")
        _ = p.personChoice("Mina Kim")
        let field = p.wait(p.web.textFields["To"].firstMatch, "People filter")
        field.tap()
        p.wait(p.app.keyboards.firstMatch, "Keyboard")
        field.typeText("bookkeeping")
        p.text("No one matches")
        p.capture("95-dm-empty")
    }

    @MainActor
    func testEEmptySearch() throws {
        let p = Phone(self)
        try p.launch()
        p.more()
        let field = p.wait(p.web.searchFields.firstMatch, "Search")
        field.tap()
        p.wait(p.app.keyboards.firstMatch, "Keyboard")
        field.typeText("bookkeeping")
        p.text("No messages match")
        p.capture("96-search-empty")
        let keyboard = p.app.keyboards.firstMatch
        if keyboard.exists {
            let done = p.app.buttons["Done"].firstMatch
            if done.exists && done.isHittable { done.tap() }
        }
        p.back()
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 10))
        p.tap("campaign-files")
        p.tap("Campaign.pdf")
        p.wait(p.button("Go to page"), "PDF")
        p.waitUntilLoaded()
        p.findInPDF()
        let search = p.wait(p.web.searchFields.firstMatch, "Find in PDF")
        search.tap()
        p.wait(p.app.keyboards.firstMatch, "Keyboard")
        search.typeText("bookkeeping")
        p.text("No results")
        p.capture("97-pdf-empty")
    }

    @MainActor
    func testFMentionAtEdge() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        let editor=p.composer()
        editor.tap()
        p.wait(p.app.keyboards.firstMatch, "Reply keyboard")
        editor.typeText("Sounds good. I’ll pair with @")
        let candidate=p.wait(p.button("Mina Kim,"), "Third person")
        p.capture("45-mentions")
        print("LAST_MENTION", candidate.frame, editor.frame)
        XCTAssertLessThanOrEqual(candidate.frame.maxY, editor.frame.minY)
        candidate.tap()
        XCTAssertTrue(candidate.waitForNonExistence(timeout:5))
        p.waitForDraft("Mina Kim")
        p.capture("mention-chosen")
    }
