import XCTest

/// Each flow launches the installed simulator app. Only XCTest receives test credentials.
@MainActor
private final class Phone {
    let app = XCUIApplication()
    var web: XCUIElement { app.webViews.firstMatch }
    let test: XCTestCase

    init(_ test: XCTestCase) {
        self.test = test
        test.continueAfterFailure = false
    }

    func capture(_ name: String) {
        // Include the keyboard, UIKit popovers and the final frame of the transition.
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.45))
        let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        image.name = name
        image.lifetime = .keepAlways
        test.add(image)
    }

    @discardableResult
    func wait(_ element: XCUIElement, _ name: String) -> XCUIElement {
        let ok = element.waitForExistence(timeout: 35)
        if !ok {
            capture("Missing " + name)
            print("Missing", name)
        }
        XCTAssertTrue(ok, name)
        return element
    }

    func button(_ title: String) -> XCUIElement {
        web.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", title)).firstMatch
    }

    func tap(_ label: String) { wait(button(label), label).tap() }
    func exact(_ label: String) { wait(web.buttons[label].firstMatch, label).tap() }
    func toggle(_ label: String, enabled: Bool) {
        // WebKit exposes an aria-pressed button to XCTest as a switch.
        let item = wait(web.switches[label].firstMatch, label)
        item.tap()
        let changed = web.switches.matching(
            NSPredicate(format: "label == %@ AND value == %@", label, enabled ? "1" : "0")
        ).firstMatch
        wait(changed, "Updated " + label)
    }
    func native(_ label: String) { wait(app.buttons[label].firstMatch, label).tap() }
    func back() { wait(app.navigationBars.buttons["mobile.back"], "Back").tap() }
    func more() { wait(app.navigationBars.buttons["mobile.action"], "Action").tap() }
    func tab(_ label: String) {
        let identifiers = ["Home":"home", "Messages":"dm", "DMs":"dm", "Notifications":"notes",
                           "Activity":"notes", "Files":"files", "Data":"data"]
        let id = identifiers[label].map { "mobile.tab." + $0 } ?? label
        wait(app.tabBars.buttons[id].firstMatch, label).tap()
    }
    func close() { exact("Close") }

    func waitUntilLoaded() {
        let busy = web.staticTexts.matching(
            NSPredicate(format: "label IN %@", ["Loading…", "Opening file…", "Opening PDF…", "Rendering page…"])
        ).firstMatch
        XCTAssertTrue(busy.waitForNonExistence(timeout: 18), "Loading did not finish")
    }

    @discardableResult
    func text(_ label: String) -> XCUIElement {
        wait(web.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", label)).firstMatch, label)
    }

    func launch(alternate: Bool = false) throws {
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        wait(web, "Bundled workspace")
        let workspace = app.navigationBars.buttons["mobile.workspace"]
        // The WebView is visible before the bundled app has resolved its session.
        // Wait for an actual route, even on a cold installation.
        let deadline = Date(timeIntervalSinceNow: 45)
        while !workspace.exists && !web.buttons["Continue"].firstMatch.exists && !web.buttons["Sign in"].firstMatch.exists && Date() < deadline {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.3))
        }
        if !workspace.exists {
            let env = ProcessInfo.processInfo.environment
            let prefix = alternate ? "MOBILE_OTHER_" : "MOBILE_TEST_"
            let origin = try XCTUnwrap(env[prefix + "ORIGIN"])
            XCTAssertTrue(origin.hasPrefix("http://127.0.0.1:"))
            let password = try XCTUnwrap(env[prefix + "PASSWORD"])
            if web.buttons["Continue"].exists {
                let address = wait(web.textFields.firstMatch, "Workspace address")
                if !alternate { capture("01-connect") }
                let addressKeyboard = app.keyboards.firstMatch
                let target = address.coordinate(withNormalizedOffset: CGVector(dx:0.38,dy:0.5))
                target.tap()
                if !addressKeyboard.waitForExistence(timeout:8) { target.tap() }
                wait(addressKeyboard,"Address keyboard")
                address.typeText(origin)
                wait(web.descendants(matching: .any).matching(
                    NSPredicate(format: "label BEGINSWITH %@", "I trust this network")
                ).firstMatch, "Local network confirmation").tap()
                exact("Continue")
            }
            // The workspace lookup may outlive the keyboard animation. The
            // address input is still first until the sign-in form mounts.
            wait(web.secureTextFields.firstMatch, "Sign-in form")
            let email = wait(web.textFields["Email"].firstMatch, "Email")
            // The iOS URL keyboard may still be dismissing the connection form.
            if app.keyboards.firstMatch.exists {
                _ = app.keyboards.firstMatch.waitForNonExistence(timeout: 4)
            }
            // The current keyboard can disappear one frame after the next
            // form has appeared. A tap then dismisses the old keyboard only.
            let keyboard = app.keyboards.firstMatch
            let fieldAnchor = CGVector(dx: 0.35, dy: 0.5)
            email.coordinate(withNormalizedOffset: fieldAnchor).tap()
            if !keyboard.waitForExistence(timeout: 6) {
                email.coordinate(withNormalizedOffset: fieldAnchor).tap()
            }
            wait(keyboard, "Email keyboard")
            let account = alternate ? "owner@example.test" : "jinsu@example.test"
            if (email.value as? String ?? "") != account {
                email.typeText(account)
            }
            // WebKit publishes the updated value asynchronously on a cold launch.
            // Do not retype or continue to the password until it actually matches.
            let populated = web.textFields.matching(NSPredicate(
                format: "label == %@ AND value == %@", "Email", account
            )).firstMatch
            wait(populated, "Email should reach the sign-in form")
            if !alternate { capture("02-sign-in") }
            let field = wait(web.secureTextFields.firstMatch, "Password")
            RunLoop.current.run(until:Date(timeIntervalSinceNow:0.6))
            field.coordinate(withNormalizedOffset:fieldAnchor).tap()
            RunLoop.current.run(until:Date(timeIntervalSinceNow:0.7))
            field.typeText(password)
            let formReady = Date(timeIntervalSinceNow: 10)
            while (field.value as? String ?? "").isEmpty && Date()<formReady {
                RunLoop.current.run(until:Date(timeIntervalSinceNow:0.25))
            }
            XCTAssertFalse((field.value as? String ?? "").isEmpty,"Test password present before submitting")
            RunLoop.current.run(until:Date(timeIntervalSinceNow:1.0))
            // On short screens, WebKit's accessory may obscure most of the
            // submit button while the password keyboard is appearing.
            let done = app.buttons["Done"].firstMatch
            if done.exists && done.isHittable {
                done.tap()
                _ = keyboard.waitForNonExistence(timeout:6)
            }
            RunLoop.current.run(until:Date(timeIntervalSinceNow:1.2))
            exact("Sign in")
            if !alternate {
                wait(workspace, "Home menu while channel lists load")
                wait(button("Threads"), "Threads during startup")
                if !button("discussion").exists { capture("80-home-loading") }
            }
        }
        wait(app.navigationBars.buttons["mobile.workspace"], "Workspace menu")
        wait(button(alternate ? "general" : "discussion"), "Joined channels")
    }

    func discussion() {
        tap("discussion")
        text("Kicking off the mobile pass")
    }

    func thread() {
        discussion()
        text("Kicking off the mobile pass").tap()
        text("The table can stay above")
    }

    func assets() {
        tab("Files")
        tap("Dashboard")
        tap("assets")
        wait(button("Campaign.pdf"), "PDF in the repository")
    }
}

final class PhoneFlow: XCTestCase {
    @MainActor
    func test01Account() throws {
        let p = Phone(self)
        try p.launch()
        p.capture("03-home")
        p.native("mobile.workspace")
        p.wait(p.app.buttons["Settings"].firstMatch, "Settings")
        p.capture("04-workspace-menu")
        p.native("Settings")
        p.wait(p.web.buttons["Upload photo"].firstMatch, "Profile")
        p.capture("05-settings")
        p.tap("About Work System")
        p.capture("06-about")
        p.back()
        p.back()
        p.exact("Create a channel")
        p.capture("07-new-channel")
        p.close()
        p.tap("Browse channels")
        p.capture("08-channels")
        p.toggle("Archived", enabled: true)
        p.waitUntilLoaded()
        let archivedIsEmpty = p.web.staticTexts["No matching channels."].waitForExistence(timeout: 5)
        p.capture("09-archived-empty")
        p.back()
        p.exact("More for Dashboard")
        p.capture("10-project-menu")
        p.close()
        XCTAssertTrue(archivedIsEmpty, "Active channels should not appear under Archived")
    }

    @MainActor
    func test02Conversations() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Messages")
        p.wait(p.button("Anna Park"), "Direct message")
        p.capture("11-directs")
        p.exact("New message")
        p.wait(p.button("Mina Kim"), "People loaded")
        p.capture("12-compose-dm")
        p.tap("Anna Park")
        p.tap("Mina Kim")
        p.capture("13-compose-group")
        p.back()
        p.tap("Anna Park")
        p.text("Are we ready for the review?")
        p.capture("14-direct")
        p.back()
        p.tab("Notifications")
        p.wait(p.button("Notification actions"), "Notification")
        p.capture("15-activity")
        p.tap("Notification actions")
        p.capture("16-activity-actions")
    }

    @MainActor
    func test03Home() throws {
        let p = Phone(self)
        try p.launch()
        for (name, label) in [("17-following", "Threads"), ("18-sent", "Sent"), ("19-later", "Later"), ("20-issues", "My issues")] {
            p.tap(label)
            if label == "Threads" {
                p.wait(p.button("Try again"), "Interrupted first load")
                p.capture("81-feed-failed")
                p.exact("Try again")
                p.text("Kicking off the mobile pass")
                p.capture("82-feed-recovered")
            }
            p.waitUntilLoaded()
            p.capture(name)
            p.back()
        }
    }

    @MainActor
    func test04Search() throws {
        let p = Phone(self)
        try p.launch()
        p.more()
        let field = p.wait(p.web.searchFields.firstMatch, "Search")
        field.tap()
        p.wait(p.app.keyboards.firstMatch,"Search keyboard")
        p.capture("84-search-focus")
        field.typeText("dashboard")
        p.wait(p.button("Anna Park"), "Message search result")
        p.capture("21-search")
        p.more()
        p.capture("22-search-filters")
        p.close()
        p.exact("Channels")
        p.capture("23-search-channel")
        p.exact("People")
        p.capture("24-search-people")
    }

    @MainActor
    func test05Channel() throws {
        let p = Phone(self)
        try p.launch()
        p.discussion()
        p.capture("25-channel")
        p.more()
        p.wait(p.app.buttons["Members"].firstMatch, "Members")
        p.capture("26-channel-menu")
        p.native("Members")
        p.capture("27-members")
        p.close()
        p.more()
        p.native("Notifications")
        p.capture("28-notifications")
        p.app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.8)).tap()
        p.more()
        p.native("Edit details")
        p.capture("29-details")
        p.close()
        p.text("Kicking off the mobile pass").press(forDuration: 1)
        p.wait(p.app.buttons["Copy link"].firstMatch, "Message menu")
        p.capture("25-context-menu")
        p.native("Copy link")
    }

    @MainActor
    func test06Thread() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        p.capture("30-thread")
        p.more()
        p.wait(p.app.buttons["Share"].firstMatch, "Share")
        p.capture("31-thread-menu")
        p.native("Share")
        p.wait(p.button("Mina Kim"), "Recipients loaded")
        p.capture("32-share")
        p.tap("Mina Kim")
        p.capture("33-share-note")
        p.close()
        p.more()
        p.native("View context")
        p.text("This message")
        p.capture("34-context")
        p.close()
        p.exact("Add reaction")
        p.wait(p.web.searchFields.firstMatch, "Emoji picker")
        p.capture("35-emoji")
        p.close()
        for (name, label) in [("36-shares", "Shares"), ("37-linked-issues", "Issues"), ("38-thread-files", "Files")] {
            p.tap(label)
            p.capture(name)
        }
        p.tap("Replies")
        p.text("I’ll check the numbers.").tap()
        p.capture("39-subthread")
    }

    @MainActor
    func test07Actions() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        p.text("I’ll check the numbers.").press(forDuration: 1)
        p.wait(p.app.buttons["Copy link"].firstMatch, "Reply menu")
        p.capture("40-own-menu")
        p.native("Edit")
        p.capture("41-edit")
        p.close()
        p.text("I’ll check the numbers.").press(forDuration: 1)
        p.native("Delete")
        p.capture("42-delete")
        p.close()
    }

    @MainActor
    func test08Reply() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        let input = p.wait(p.web.textViews.firstMatch, "Reply")
        input.tap()
        input.typeText("Please confirm the changes.")
        p.capture("46-draft")
        p.toggle("Send to channel", enabled: true)
        p.capture("47-also-send")
        p.toggle("Send to channel", enabled: false)
        p.exact("Send")
        p.text("Please confirm the changes.")
        p.capture("52-reply-sent")
        p.app.terminate()
        try p.launch()
        p.capture("77-home-read")
    }

    @MainActor
    func test09Repository() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Files")
        p.wait(p.button("Dashboard"), "Project files")
        p.capture("53-files")
        p.tap("Dashboard")
        p.wait(p.button("README.md"), "Readme")
        p.capture("54-folder")
        p.tap("README.md")
        p.text("June campaign")
        p.capture("55-markdown")
        p.more()
        p.wait(p.app.buttons["Save a copy"].firstMatch, "File commands")
        p.capture("56-file-menu")
        p.native("Copy file path")
        p.back()
        p.tap("assets")
        p.tap("Cover.svg")
        p.wait(p.web.switches["Zoom image"], "Image")
        p.capture("57-image")
        p.back()
        p.tap("Outline.wav")
        p.text("Outline.wav")
        p.capture("58-project-audio")
        p.back()
        p.tap("intro.mp4")
        p.waitUntilLoaded()
        let fileMenu = p.wait(p.app.navigationBars.buttons["mobile.action"], "Video loaded")
        XCTAssertTrue(fileMenu.wait(for: \.isEnabled, toEqual: true, timeout: 18))
        p.capture("58-project-video")
        p.back()
        p.tap("안내서.pdf")
        p.wait(p.button("Next page"), "Read the three-page GitHub sample")
        p.waitUntilLoaded()
        p.capture("58-project-guide")
        p.more()
        p.native("Reload")
        p.wait(p.button("Next page"), "Reauthorized document")
        p.back()
        p.back()
        p.tap("src")
        p.tap("stats.ts")
        p.text("export const total")
        p.capture("63-code")
    }

    @MainActor
    func test10Document() throws {
        let p = Phone(self)
        try p.launch()
        p.assets()
        p.tap("Campaign.pdf")
        p.wait(p.button("Next page"), "Open PDF")
        p.waitUntilLoaded()
        p.capture("58-project-pdf")
        p.exact("Find")
        let search = p.wait(p.web.searchFields.firstMatch, "Find in PDF")
        search.tap()
        search.typeText("budget")
        p.text("1/2")
        p.capture("60-pdf-find")
        p.exact("Next result")
        p.text("2/2")
        p.capture("61-pdf-next")
        p.exact("Close find")
        p.exact("Rotate")
        p.capture("62-pdf-rotate")
    }

    @MainActor
    func test11Data() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Data")
        p.wait(p.button("Warehouse"), "Warehouse")
        p.capture("64-data")
        p.tap("Warehouse")
        p.wait(p.button("Monthly revenue"), "Available metrics")
        p.capture("65-database")
        p.tap("sales")
        p.wait(p.button("orders"), "Available tables")
        p.capture("66-schema")
        p.tap("orders")
        p.wait(p.button("id, 1001"), "Orders")
        p.capture("67-table")
        p.exact("id, 1001")
        p.capture("68-row")
        p.tap("Customers")
        p.text("1001")
        p.capture("69-entity")
        p.back()
        p.more()
        p.capture("70-table-menu")
        p.native("Filter rows")
        p.capture("71-filter")
        p.close()
        p.more()
        p.native("Visible columns")
        p.capture("72-columns")
        p.close()
        p.exact("Structure")
        p.capture("73-structure")
        let column = p.web.descendants(matching: .any).matching(
            NSPredicate(format: "label BEGINSWITH %@", "id")
        ).firstMatch
        p.wait(column, "ID column").tap()
        p.capture("74-column")
        p.back()
        p.back()
        p.tap("Monthly revenue")
        p.waitUntilLoaded()
        p.capture("75-metric")
        let group = p.web.descendants(matching: .any).matching(
            NSPredicate(format: "value == %@", "Total")
        ).firstMatch
        p.wait(group, "Group by").tap()
        let region = p.app.descendants(matching: .any).matching(
            NSPredicate(format: "label ==[c] %@", "region")
        ).firstMatch
        p.wait(region, "Group by region").tap()
        p.wait(p.button("Seoul"), "Grouped revenue")
        p.capture("76-grouped")
    }

    @MainActor
    func test12Attachments() throws {
        let p = Phone(self)
        try p.launch()
        p.tap("campaign-files")
        p.wait(p.button("Campaign.pdf"), "Chat attachments")
        p.capture("58-attachments")
        p.tap("Outline.wav")
        p.text("Outline.wav")
        p.capture("58-audio")
        p.back()
        p.tap("Campaign notes.md")
        p.text("Campaign notes")
        p.capture("58-attachment-markdown")
        p.back()
        p.tap("Campaign.pdf")
        p.wait(p.button("Next page"), "PDF in the conversation")
        p.waitUntilLoaded()
        p.capture("59-pdf")
    }

    @MainActor
    func test13Compose() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        let input = p.wait(p.web.textViews.firstMatch, "Compose a reply")
        input.tap()
        input.typeText("Sounds good. I’ll pair with @")
        p.wait(p.button("Mina Kim"), "Mention suggestions")
        p.capture("45-mentions")
        input.typeText("m tomorrow.\nWe can look at the table together.\nThe first column should stay visible.")
        p.capture("48-multiline")
        p.toggle("Formatting", enabled: true)
        p.capture("49-formatting")
        p.toggle("Formatting", enabled: false)
        p.wait(p.web.switches["Issue"], "Compose an issue").tap()
        p.capture("50-issue-settings")
        p.close()
        p.exact("Attach")
        let link = p.wait(p.app.menuItems["Link a file"].firstMatch, "Link a file")
        p.capture("43-attach")
        link.tap()
        p.wait(p.button("README.md"), "Files in Dashboard")
        p.capture("44-file-picker")
    }

    @MainActor
    func test13ChannelFilter() throws {
        let p = Phone(self)
        try p.launch()
        p.tap("Browse channels")
        let field = p.wait(p.web.searchFields.firstMatch, "Find a channel")
        field.tap()
        field.typeText("bookkeeping")
        p.text("No matching channels.")
        p.capture("83-channel-filter")
    }

    @MainActor
    func test13PersonFilter() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Messages")
        p.exact("New message")
        let field = p.wait(p.web.searchFields.firstMatch, "Name or email")
        field.tap()
        field.typeText("Mina")
        p.wait(p.button("Mina Kim"), "Filtered person")
        p.capture("85-person-filter")
    }

    @MainActor
    func test13FileFilter() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Files")
        let field = p.wait(p.web.searchFields.firstMatch, "Find a project")
        field.tap()
        field.typeText("Dash")
        p.wait(p.button("Dashboard"), "Filtered project")
        p.capture("86-file-filter")
    }

    @MainActor
    func test13DatabaseFilter() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Data")
        let field = p.wait(p.web.searchFields.firstMatch, "Find a database")
        field.tap()
        field.typeText("Ware")
        p.wait(p.button("Warehouse"), "Filtered database")
        p.capture("87-data-filter")
    }

    @MainActor
    func test14DarkAppearance() throws {
        let p = Phone(self)
        try p.launch()
        p.native("mobile.workspace")
        p.native("Settings")
        p.exact("Dark")
        p.capture("05-settings-dark")
        p.back()
        p.wait(p.button("discussion"), "Home channel")
        p.capture("03-home-dark")
        p.tab("Messages")
        p.wait(p.button("Anna Park"), "Direct message")
        p.capture("11-directs-dark")
        p.tab("Notifications")
        p.wait(p.button("Notification actions"), "Notification")
        p.capture("15-activity-dark")
        p.tab("Data")
        p.wait(p.button("Warehouse"), "Warehouse")
        p.capture("64-data-dark")
        p.tap("Warehouse")
        p.tap("sales")
        p.tap("orders")
        p.wait(p.button("id, 1001"), "Orders")
        p.capture("67-table-dark")
        p.back()
        p.back()
        p.back()
        p.assets()
        p.tap("Campaign.pdf")
        p.wait(p.button("Next page"), "Open PDF")
        p.waitUntilLoaded()
        p.capture("58-project-pdf-dark")
        p.back()
        p.back()
        p.back()
        p.tab("Home")
        p.discussion()
        p.capture("25-channel-dark")
        p.text("Kicking off the mobile pass").tap()
        p.text("The table can stay above")
        p.capture("30-thread-dark")
        p.wait(p.web.textViews.firstMatch, "Reply").tap()
        p.capture("48-multiline-dark")
    }

    @MainActor
    func test14LiveReply() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        p.waitUntilLoaded()
        let link = try XCTUnwrap(ProcessInfo.processInfo.environment["MOBILE_TEST_PEER"])
        let url = try XCTUnwrap(URL(string: link))
        guard url.scheme == "http", url.host == "127.0.0.1" else { throw URLError(.badURL) }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        let reply = expectation(description: "Another member replied to the open thread")
        URLSession.shared.dataTask(with: request) { _, response, error in
            XCTAssertNil(error)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 204)
            reply.fulfill()
        }.resume()
        wait(for: [reply], timeout: 15)
        // Faster than the polling interval, without reopening the thread.
        p.text("The schedule is confirmed.")
        p.capture("160-live-reply")
    }

    @MainActor
    func test15ChangeWorkspace() throws {
        let p = Phone(self)
        try p.launch()
        p.native("mobile.workspace")
        p.native("Settings")
        p.exact("Use device settings")
        p.back()
        p.native("mobile.workspace")
        p.native("Sign out")
        p.exact("Sign out")
        p.wait(p.web.buttons["Continue"].firstMatch, "Disconnected")
        p.app.terminate()

        try p.launch(alternate: true)
        XCTAssertFalse(p.button("discussion").exists)
        p.tap("general")
        p.text("Campaign review").tap()
        p.text("Attached to this thread")
        let input = p.wait(p.web.textViews.firstMatch, "Reply in the new workspace")
        input.tap()
        input.typeText("Sent from the iPhone simulator")
        p.capture("78-sample-reply")
        p.exact("Send")
        p.text("Sent from the iPhone simulator")
        p.back()
        p.back()
        p.tab("Files")
        p.wait(p.button("Project flow"), "Project in the new workspace")
        XCTAssertFalse(p.button("Dashboard").exists)
        p.capture("79-sample-files")
    }
}
