    @MainActor
    func testAWorkspaceActions() throws {
        let p = Phone(self)
        try p.launch()
        p.native("mobile.workspace")
        p.native("Sign out")
        p.wait(p.web.buttons["Sign out"].firstMatch, "Confirm sign out")
        p.capture("89-sign-out")
    }

    @MainActor
    func testBUnread() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Notifications")
        p.wait(p.button("Notification actions"), "Activity")
        p.exact("Unread")
        p.wait(p.button("Notification actions"), "Unread activity")
        p.capture("90-activity-unread")
        p.exact("Mark all read")
        p.text("across all your devices")
        p.capture("91-read-all")
    }

    @MainActor
    func testCFeedActions() throws {
        let p = Phone(self)
        try p.launch()
        p.tap("Sent")
        p.waitUntilLoaded()
        p.tap("All conversations")
        p.wait(p.web.searchFields.firstMatch, "Find a conversation")
        p.waitUntilLoaded()
        p.capture("92-sent-filter")
        p.close()
        p.back()
        p.tap("Later")
        p.waitUntilLoaded()
        p.exact("Completed")
        p.text("No completed messages.")
        p.capture("93-later-completed")
    }

    @MainActor
    func testDGroup() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Messages")
        p.tap("Launch team")
        p.wait(p.web.textViews.firstMatch, "Group message")
        p.waitUntilLoaded()
        p.capture("94-group")
        p.back()
        p.exact("New message")
        p.wait(p.button("Mina Kim"), "People")
        let field = p.wait(p.web.searchFields.firstMatch, "People filter")
        field.tap()
        p.wait(p.app.keyboards.firstMatch, "Keyboard")
        field.typeText("bookkeeping")
        p.text("No matches.")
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
        p.text("No matches.")
        p.capture("96-search-empty")
        p.back()
        p.tap("campaign-files")
        p.tap("Campaign.pdf")
        p.wait(p.button("Next page"), "PDF")
        p.waitUntilLoaded()
        p.exact("Find")
        let search = p.wait(p.web.searchFields.firstMatch, "Find in PDF")
        search.tap()
        p.wait(p.app.keyboards.firstMatch, "Keyboard")
        search.typeText("bookkeeping")
        p.text("No results")
        p.capture("97-pdf-empty")
    }
