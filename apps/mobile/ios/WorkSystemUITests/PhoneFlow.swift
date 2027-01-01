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

    func findInPDF() {
        // The floating controls hide while reading. Wake them with a single
        // tap on the paper, as a reader would after pausing on the document.
        let find = wait(web.buttons["Find in PDF"].firstMatch, "PDF search")
        web.coordinate(withNormalizedOffset: CGVector(dx: 0.70, dy: 0.47)).tap()
        XCTAssertTrue(find.wait(for: \.isHittable, toEqual: true, timeout: 2))
        find.tap()
    }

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

    // On a new runtime QuickPath sometimes appears after the first tap.
    // Only dismiss the keyboard's own onboarding, never a page action.
    private func finishKeyboardIntro() {
        let intro = app.keyboards.firstMatch.buttons["Continue"].firstMatch
        if intro.exists && intro.isHittable { intro.tap() }
    }

    // A cold WebView can publish its field before it has a layout. Don't
    // query hittability against an empty accessibility frame.
    private func focusAddress(_ address: XCUIElement) {
        let ready = Date(timeIntervalSinceNow: 20)
        repeat {
            if address.exists {
                let frame = address.frame
                if !frame.isEmpty && !frame.isInfinite && !frame.isNull &&
                    frame.intersects(app.frame) && address.isHittable {
                    address.coordinate(withNormalizedOffset: CGVector(dx: 0.38, dy: 0.5)).tap()
                    return
                }
            }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.25))
        } while Date() < ready
        capture("Workspace address not reachable")
        XCTFail("Workspace address did not become hittable")
    }

    func launch(alternate: Bool = false) throws {
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let workspace = app.navigationBars.buttons["mobile.workspace"].firstMatch
        // On a restored session the native bar is the first stable route.
        // Leave WebKit accessibility to the controls used by this scenario.
        if !alternate, workspace.waitForExistence(timeout: 5) { return }
        wait(web, "Bundled workspace")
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
                var address = wait(web.textFields.firstMatch, "Workspace address")
                if !alternate { capture("01-connect") }
                let keyboard = app.keyboards.firstMatch
                focusAddress(address)
                // On a busy cold simulator the keyboard can be advertised for
                // a single snapshot without any usable keys. Re-focus only on
                // the unchanged form. No text or action has been submitted.
                func canType() -> Bool {
                    keyboard.waitForExistence(timeout: 8)
                        && keyboard.keys.firstMatch.waitForExistence(timeout: 5)
                        && keyboard.exists
                }
                if !canType(), address.exists, address.isHittable,
                   !web.buttons["Continue"].firstMatch.isEnabled {
                    address.tap()
                }
                if !canType() {
                    // A cold simulator can lose the WebKit accessibility process
                    // during keyboard startup. Activate would reuse its stale field.
                    // Relaunch only before entering anything, never after submitting.
                    capture("Address keyboard not presented on first touch")
                    app.terminate()
                    app.launch()
                    let next = wait(web.buttons["Continue"].firstMatch, "Fresh connection screen")
                    XCTAssertFalse(next.isEnabled)
                    address = wait(web.textFields.firstMatch, "Return to the untouched address field")
                    focusAddress(address)
                    if !canType(), address.exists, address.isHittable,
                       !next.isEnabled { address.tap() }
                }
                wait(keyboard, "Address keyboard")
                finishKeyboardIntro()
                address.typeText(origin)
                let consent = wait(web.switches.matching(
                    NSPredicate(format: "label BEGINSWITH %@", "I trust this network")
                ).firstMatch, "Local network confirmation")
                let next = web.buttons["Continue"].firstMatch
                let check = {
                    consent.coordinate(withNormalizedOffset: CGVector(dx: 0.025, dy: 0.5)).tap()
                }
                check()
                if !next.wait(for: \.isEnabled, toEqual: true, timeout: 3),
                   consent.value as? String == "0" {
                    // The simulator's first-use keyboard tip may take the first
                    // tap and move the form. Reacquire the unchecked control.
                    check()
                }
                XCTAssertTrue(next.wait(for: \.isEnabled, toEqual: true, timeout: 8))
                next.tap()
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
            finishKeyboardIntro()
            let populated = web.textFields.matching(NSPredicate(
                format: "label == %@ AND value == %@", "Email", account
            )).firstMatch
            if (email.value as? String ?? "").isEmpty {
                email.typeText(account)
            }
            // The keyboard can disappear during cold WebKit input. Reacquire
            // the empty field only if no characters arrived and focus was lost.
            // Never append to a partial address or repeat a sign-in request.
            if !populated.waitForExistence(timeout: 6), !keyboard.exists,
               email.exists, email.isHittable, (email.value as? String ?? "").isEmpty {
                capture("Keyboard dismissed before email delivery")
                email.tap()
                wait(keyboard, "Return to email keyboard")
                finishKeyboardIntro()
                if (email.value as? String ?? "").isEmpty { email.typeText(account) }
            }
            wait(populated, "Email should reach the sign-in form")
            if !alternate { capture("02-sign-in") }
            let field = wait(web.secureTextFields.firstMatch, "Password")
            RunLoop.current.run(until:Date(timeIntervalSinceNow:0.6))
            field.coordinate(withNormalizedOffset:fieldAnchor).tap()
            RunLoop.current.run(until:Date(timeIntervalSinceNow:0.7))
            wait(keyboard, "Sign-in keyboard")
            field.typeText(password)
            // WebKit may withhold the secure field's accessibility value.
            // The form enables submission only when both fields have input.
            let submit = web.buttons["Sign in"].firstMatch
            RunLoop.current.run(until:Date(timeIntervalSinceNow:1.0))
            // On short screens, WebKit's accessory may obscure most of the
            // submit button while the password keyboard is appearing.
            let done = app.buttons["Done"].firstMatch
            if done.exists && done.isHittable {
                done.tap()
                _ = keyboard.waitForNonExistence(timeout:6)
            }
            wait(submit, "Sign in action")
            XCTAssertTrue(submit.wait(for: \.isEnabled, toEqual: true, timeout: 15),
                          "The sign-in form must be complete before submission")
            XCTAssertTrue(submit.wait(for: \.isHittable, toEqual: true, timeout: 10))
            submit.tap()
            if !alternate {
                wait(workspace, "Home menu while channel lists load")
                wait(button("Threads"), "Threads during startup")
                if !button("discussion").exists { capture("80-home-loading") }
            }
        }
        wait(workspace, "Workspace menu")
        if alternate { wait(web.buttons["# general"].firstMatch, "Alternate workspace directory") }
    }

    func composer() -> XCUIElement {
        let editor = web.textViews.firstMatch
        if editor.waitForExistence(timeout: 3) { return editor }
        return wait(web.descendants(matching: .any).matching(NSPredicate(
            format: "label BEGINSWITH %@ AND NOT label BEGINSWITH %@", "Reply", "Reply to "
        )).firstMatch, "Reply editor")
    }

    func waitForDraft(_ draft: String) {
        let editor = composer()
        let end = Date(timeIntervalSinceNow: 10)
        while Date() < end {
            if (editor.value as? String ?? "").contains(draft) || editor.label.contains(draft) { return }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.15))
        }
        XCTFail("The following draft did not survive the interrupted send")
    }

    func control(_ label: String) -> XCUIElement {
        wait(web.descendants(matching: .any).matching(
            NSPredicate(format: "label BEGINSWITH[c] %@", label)
        ).firstMatch, label)
    }

    func personChoice(_ name: String) -> XCUIElement {
        // A selectable recipient is a toggle, while the DM row is a button.
        wait(web.descendants(matching: .any).matching(
            NSPredicate(format: "(elementType == %d OR elementType == %d OR elementType == %d) AND label CONTAINS[c] %@",
                        XCUIElement.ElementType.switch.rawValue, XCUIElement.ElementType.checkBox.rawValue,
                        XCUIElement.ElementType.button.rawValue, name)
        ).firstMatch, name)
    }

    func menuAction(_ label: String) -> XCUIElement {
        // UIKit exposes the subtitle as part of the accessible action name on some releases.
        wait(app.descendants(matching: .any).matching(
            NSPredicate(format: "label BEGINSWITH[c] %@ AND (elementType == %d OR elementType == %d)",
                        label, XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.menuItem.rawValue)
        ).firstMatch, label)
    }

    func menu(_ label: String) {
        let action = app.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@ AND (elementType == %d OR elementType == %d)",
                        label, XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.menuItem.rawValue)
        ).firstMatch
        wait(action, label).tap()
    }

    func mirror(enabled: Bool) {
        let switcher = control("Also send")
        switcher.tap()
        let action = enabled ? button("Send to thread and") : web.buttons["Send"].firstMatch
        wait(action, "The send destination reflects the checkbox")
    }

    func activity() -> XCUIElement {
        tab("Activity")
        return wait(web.buttons.matching(NSPredicate(
            format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@ OR label CONTAINS[c] %@",
            "Anna Park", "Mina Kim", "Jinsu Choi"
        )).firstMatch, "Activity item")
    }

    func browse() {
        exact("Add a workspace channel")
        native("Browse channels")
        wait(web.searchFields.firstMatch, "Channel search")
    }

    func discussion() {
        let row = wait(button("discussion"), "Project discussion")
        // The last project row can be visible through the tab bar's scroll
        // edge while it is still out of reach. Bring the whole row above it.
        let safeBottom = min(web.frame.maxY, app.tabBars.firstMatch.frame.minY)
        if row.frame.maxY + 16 > safeBottom || !row.isHittable {
            let start = web.coordinate(withNormalizedOffset: CGVector(dx: 0.65, dy: 0.72))
            start.press(forDuration: 0.08, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -150)),
                        withVelocity: .slow, thenHoldForDuration: 0.25)
        }
        XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 8))
        row.coordinate(withNormalizedOffset: CGVector(dx: 0.34, dy: 0.5)).tap()
        text("Kicking off the mobile pass")
    }

    func thread() {
        discussion()
        // The multiline post also contains an interactive mention. Wait for
        // the channel transition and use the first line of ordinary text.
        let post = text("Kicking off the mobile pass")
        XCTAssertTrue(post.wait(for: \.isHittable, toEqual: true, timeout: 8))
        post.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.12)).tap()
        text("The table can stay above")
    }

    func timelineDiscussion() {
        discussion()
        text("Can you review the timeline before Friday?").tap()
        control("Replies")
    }

    func spacingDiscussion() {
        discussion()
        text("Spacing tokens are updated.").tap()
        control("Replies")
    }

    // Restore the real session after the conversation checks. No enrollment
    // or tap is simulated. Only SpringBoard can show this terminated-app alert.
    func verifySimulatorAlert(_ origin: String) async throws {
        #if targetEnvironment(simulator)
        func checkpoint(_ step: String) async throws -> Int {
            let url = try XCTUnwrap(URL(string: origin + "/api/commands/simulator." + step))
            guard url.scheme == "http", url.host == "127.0.0.1" else { throw URLError(.badURL) }
            let timeout: TimeInterval = step == "readyForPermission" ? 85 : 20
            var request = URLRequest(url: url, timeoutInterval: timeout)
            request.httpMethod = "POST"
            request.setValue("alert", forHTTPHeaderField: "X-XCTest")
            let (_, response) = try await URLSession.shared.data(for: request)
            return try XCTUnwrap(response as? HTTPURLResponse).statusCode
        }

        app.terminate()
        XCTAssertTrue(app.wait(for: .notRunning, timeout: 10))
        let armed = try await checkpoint("arm")
        if armed == 204 { return } // Outside the dedicated CI suite.
        XCTAssertEqual(armed, 200)
        app.launch()
        let checked = try await checkpoint("readyForPermission")
        guard checked == 200 else {
            capture("Missing authenticated notification support check")
            return XCTFail("The restored app did not check notification support")
        }
        let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let prompt = board.alerts.firstMatch
        let allow = prompt.buttons["Allow"].firstMatch
        guard allow.waitForExistence(timeout: 45) else {
            capture("Missing notification permission")
            return XCTFail("Expected the system notification prompt")
        }
        let text = ([prompt.label] + prompt.staticTexts.allElementsBoundByIndex.map(\.label))
            .joined(separator: " ")
        guard text.contains("Work System"), text.localizedCaseInsensitiveContains("notification") else {
            return XCTFail("Unexpected permission prompt")
        }
        allow.tap()
        XCTAssertTrue(prompt.waitForNonExistence(timeout: 10))
        app.terminate()
        XCTAssertTrue(app.wait(for: .notRunning, timeout: 10))

        let sent = try await checkpoint("alert")
        XCTAssertEqual(sent, 200)
        let notice = board.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS[c] %@", "You have a new notification")).firstMatch
        if !notice.waitForExistence(timeout: 3) || !notice.isHittable {
            // The banner can expire before the first accessibility snapshot.
            board.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0)).press(
                forDuration: 0.1, thenDragTo: board.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.85)))
        }
        let visible = notice.waitForExistence(timeout: 8) && notice.frame.intersects(board.frame)
        capture("Terminated app notification")
        XCTAssertTrue(visible, "SpringBoard must display the simulator alert")
        XCTAssertEqual(app.state, .notRunning)
        #endif
    }

    private func checkpointRequest(_ path: String, timeout: TimeInterval) throws -> URLRequest {
        let endpoint = try XCTUnwrap(ProcessInfo.processInfo.environment["MOBILE_TEST_PEER"])
        let url = try XCTUnwrap(URL(string: endpoint + (path.isEmpty ? "" : "/" + path)))
        guard url.scheme == "http", url.host == "127.0.0.1" else { throw URLError(.badURL) }
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = "POST"
        return request
    }

    func checkpoint(_ path: String = "", timeout: TimeInterval = 20) throws {
        let request = try checkpointRequest(path, timeout: timeout)
        let done = test.expectation(description: "Workspace checkpoint: " + path)
        URLSession.shared.dataTask(with: request) { _, response, error in
            XCTAssertNil(error)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 204)
            done.fulfill()
        }.resume()
        test.wait(for: [done], timeout: timeout)
    }

    // ConversationTitle exposes "title, context". Restrict the query to
    // UIKit so neither a row with the same text nor a transiently empty
    // WebKit tree can be mistaken for navigation.
    private func readerTitle(_ title: String) -> XCUIElement {
        app.navigationBars.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@ OR label BEGINSWITH %@", title, title + ", ")
        ).firstMatch
    }

    // Only for opening a reader. Never repeat a command. Give UIKit time
    // to commit the destination before inspecting the old web row again.
    func openReaderRow(_ source: XCUIElement, destination: XCUIElement,
                       from origin: XCUIElement? = nil) {
        let start = source.frame
        source.coordinate(withNormalizedOffset: CGVector(dx: 0.34, dy: 0.5)).tap()
        if let origin {
            if destination.waitForExistence(timeout: 6) { return }
            guard origin.exists, source.waitForExistence(timeout: 4),
                  source.isHittable, source.frame == start,
                  origin.exists, !destination.exists else { return }
            print("Reader still at the original row. Repeating the navigation tap once.")
            source.tap()
        } else {
            // The attachment channel has no catalog title.
            if source.waitForNonExistence(timeout: 6) { return }
            if !destination.exists, source.exists, source.isHittable, source.frame == start {
                source.tap()
            }
        }
    }

    // Even a UIKit title query can snapshot the entire WebKit grid. Check
    // the first response from this visit before asking XCTest for a snapshot.
    private func waitForOrderRows() async throws {
        let request = try checkpointRequest("rows", timeout: 15)
        // The app starts its 90 s command timeout only after table.describe
        // succeeds. Allow another 15 s for navigation, describe and the probe.
        let deadline = ContinuousClock.now + .seconds(105)
        var lastProbe = "no response"
        repeat {
            do {
                let (_, response) = try await URLSession.shared.data(for: request)
                let status = (response as? HTTPURLResponse)?.statusCode
                if status == 204 { return }
                if status != 202 { throw URLError(.badServerResponse) }
                lastProbe = "peer reached, still waiting for table.rows"
            } catch let error as URLError where error.code == .timedOut || error.code == .networkConnectionLost {
                // This probe reads the same observation. It never asks the app
                // to reopen the table or repeat its query.
                lastProbe = "peer transport error \(error.code.rawValue)"
            }
            try await Task.sleep(for: .seconds(1))
        } while ContinuousClock.now < deadline
        print("Orders checkpoint timed out:", lastProbe)
        throw URLError(.timedOut)
    }

    func openOrders() async throws -> XCUIElement {
        wait(readerTitle("sales"), "Sales schema navigation title")
        let orders = wait(button("orders, Table"), "Orders table in the sales schema")
        XCTAssertTrue(orders.wait(for: \.isHittable, toEqual: true, timeout: 8))
        try checkpoint("next-rows")
        orders.coordinate(withNormalizedOffset: CGVector(dx: 0.34, dy: 0.5)).tap()
        do {
            try await waitForOrderRows()
        } catch {
            capture("Orders opened without a fresh row response")
            throw error
        }
        // A server response can precede WebKit's first grid layout. Resolve
        // the exact controls before running the descendant title predicate.
        wait(app.navigationBars.buttons["mobile.action.0"].firstMatch, "Table discussion control")
        let row = firstOrder()
        XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 8), "First order is not reachable")
        wait(readerTitle("orders"), "Orders table navigation title")
        return row
    }

    func firstOrder() -> XCUIElement {
        // Resolve the pinned row by its exact accessible label. A general
        // predicate snapshots every cell while the first page is loading.
        let row = web.buttons["Row 1. id, 1001. Open details"].firstMatch
        return wait(row, "First order")
    }

    func projectFiles(captureList: Bool = false) {
        tab("Files")
        // Home also exposes “Dashboard”. Only the file browser includes its branch.
        let project = wait(web.buttons["Dashboard main"].firstMatch, "Project files on main")
        XCTAssertTrue(project.wait(for: \.isHittable, toEqual: true, timeout: 8))
        if captureList { capture("53-files") }
        project.tap()
    }

    func openAssetsFolder() {
        let project = wait(readerTitle("Dashboard"), "Project root navigation title")
        let row = wait(web.buttons["assets"].firstMatch, "Assets folder in the project root")
        XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 8))
        let folder = readerTitle("assets")
        openReaderRow(row, destination: folder, from: project)
        wait(folder, "Assets folder navigation title")
    }

    func assets() {
        projectFiles()
        openAssetsFolder()
        wait(web.buttons["Campaign.pdf"].firstMatch, "PDF in the repository")
    }
}

final class PhoneFlow: XCTestCase {
    @MainActor
    func test01Account() throws {
        let p = Phone(self)
        try p.launch()
        p.wait(p.web.buttons["More for Dashboard"].firstMatch, "Home directory")
        p.capture("03-home")
        let list = p.web
        let start = list.coordinate(withNormalizedOffset: CGVector(dx: 0.68, dy: 0.76))
        start.press(forDuration: 0.08, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -90)),
                    withVelocity: .slow, thenHoldForDuration: 0.3)
        p.capture("03-home-scroll")
        let offset = p.button("discussion").frame.minY
        p.tab("DMs")
        p.wait(p.button("Anna Park"), "Direct message")
        p.tab("Home")
        p.wait(p.button("discussion"), "Return to the same channel")
        let restored = p.button("discussion")
        let settled = Date(timeIntervalSinceNow: 5)
        while abs(restored.frame.minY - offset) > 2 && Date() < settled {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.12))
        }
        p.capture("03-home-restored")
        XCTAssertEqual(restored.frame.minY, offset, accuracy: 2)
        p.tab("Home")
        p.native("mobile.workspace")
        p.wait(p.app.buttons["Settings"].firstMatch, "Settings")
        p.capture("04-workspace-menu")
        p.native("Settings")
        p.wait(p.button("Edit profile,"), "Profile")
        p.capture("05-settings")
        p.tap("About Work System")
        p.capture("06-about")
        p.back()
        p.back()
        p.exact("Add a workspace channel")
        p.native("Create a channel")
        let create = p.wait(p.app.navigationBars.buttons["mobile.action"], "New channel")
        XCTAssertEqual(create.label, "Create")
        XCTAssertFalse(create.isEnabled)
        p.capture("07-new-channel")
        p.back()
        p.browse()
        p.capture("08-channels")
        p.toggle("Archived", enabled: true)
        p.waitUntilLoaded()
        let archivedIsEmpty = p.web.staticTexts["No archived channels"].waitForExistence(timeout: 5)
        p.capture("09-archived-empty")
        p.back()
        p.exact("More for Dashboard")
        p.wait(p.app.buttons["Project files"].firstMatch, "Project actions")
        p.capture("10-project-menu")
        p.native("Project files")
        p.wait(p.button("README.md"), "Project files opened from Home")
        XCTAssertTrue(archivedIsEmpty, "Active channels should not appear under Archived")
    }

    @MainActor
    func test02Conversations() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Messages")
        p.wait(p.button("Anna Park"), "Direct message")
        p.capture("11-directs")
        p.native("mobile.action.0")
        _ = p.personChoice("Mina Kim")
        p.capture("12-compose-dm")
        p.personChoice("Anna Park").tap()
        p.personChoice("Mina Kim").tap()
        p.capture("13-compose-group")
        p.back()
        p.tap("Anna Park")
        p.text("Are we ready for the review?")
        p.capture("14-direct")
        p.back()
        _ = p.activity()
        // The DM list also contains Anna's name. Target her notification after
        // the tab change, and give UIKit a single hold inside the row's text.
        let notice = p.wait(p.button("Anna Park sent you a message"), "Activity direct message")
        p.capture("15-activity")
        XCTAssertTrue(notice.wait(for: \.isHittable, toEqual: true, timeout: 8))
        notice.coordinate(withNormalizedOffset: CGVector(dx: 0.34, dy: 0.65)).press(forDuration: 1.2)
        let open = p.menuAction("Open thread")
        p.capture("16-activity-actions")
        p.app.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.84)).tap()
        XCTAssertTrue(open.waitForNonExistence(timeout: 8), "Activity menu did not close")
        p.wait(notice, "Activity row after menu dismissal")
    }

    @MainActor
    func test03Home() async throws {
        let p = Phone(self)
        try p.launch()
        // The native title is ready before the restored channel list. Let
        // WebKit replace its placeholders before tapping the first feed.
        p.wait(p.web.buttons["More for Dashboard"].firstMatch, "Restored home directory")
        for (name, label) in [("17-following", "Threads"), ("18-sent", "Sent"), ("19-later", "Later"), ("20-issues", "My issues")] {
            p.tap(label)
            if label == "Threads" {
                p.wait(p.button("Try again"), "Interrupted first load")
                p.capture("81-feed-failed")
                // Only release the fixture outage after observing it. The
                // actual retry must still come from the visible button.
                let origin = try XCTUnwrap(ProcessInfo.processInfo.environment["MOBILE_TEST_ORIGIN"])
                let url = try XCTUnwrap(URL(string: origin + "/api/commands/simulator.restoreFeed"))
                guard url.scheme == "http", url.host == "127.0.0.1" else { throw URLError(.badURL) }
                var request = URLRequest(url: url, timeoutInterval: 15)
                request.httpMethod = "POST"
                request.setValue("iphone", forHTTPHeaderField: "X-XCTest")
                let (_, response) = try await URLSession.shared.data(for: request)
                XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 204)
                p.exact("Try again")
                p.text("Kicking off the mobile pass")
                p.capture("82-feed-recovered")
            } else if label == "Sent" {
                p.wait(p.button("Campaign notes.md"), "Sent row includes filenames hidden in overflow")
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
        p.control("In: ").tap()
        p.wait(p.web.searchFields.firstMatch, "Choose a conversation")
        p.capture("22-search-filters")
        p.back()
        p.control("Channels").tap()
        p.capture("23-search-channel")
        p.control("People").tap()
        p.capture("24-search-people")
    }

    @MainActor
    func test05Channel() throws {
        let p = Phone(self)
        try p.launch()
        p.discussion()
        p.capture("25-channel")
        p.more()
        let members = p.menuAction("Members")
        p.capture("26-channel-menu")
        members.tap()
        p.wait(p.button("Anna Park"), "Channel member")
        p.capture("27-members")
        p.back()
        p.more()
        p.menuAction("Notifications").tap()
        p.capture("28-notifications")
        p.app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.8)).tap()
        p.more()
        p.native("Edit details")
        p.capture("29-details")
        p.back()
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
        let attach = p.web.buttons["Attach"].firstMatch
        let composerEdge = p.wait(attach, "Reply actions").frame.maxY
        p.more()
        let share = p.menuAction("Share")
        XCTAssertGreaterThan(share.frame.width, 145, "Share needs a full row for the destination")
        p.capture("31-thread-menu")
        share.tap()
        p.wait(p.button("Mina Kim"), "Recipients loaded")
        p.capture("32-share")
        p.tap("Mina Kim")
        let keyboard = p.app.keyboards.firstMatch
        if keyboard.waitForExistence(timeout: 3) {
            p.capture("share-note-keyboard")
            let done = p.app.buttons["Done"].firstMatch
            if done.exists && done.isHittable { done.tap() }
        }
        if keyboard.waitForNonExistence(timeout: 4) { p.capture("33-share-note") }
        p.close()
        p.more()
        p.native("View context")
        p.wait(p.app.navigationBars["Thread context"].firstMatch, "Thread context")

        // The same status can persist across tabs. Identify the loaded panel
        // by its own content before checking either sentence in WebKit.
        func contextText(_ phrase: String) {
            let match = p.web.descendants(matching: .any).matching(NSPredicate(
                format: "label CONTAINS %@ OR value CONTAINS %@", phrase, phrase
            )).firstMatch
            p.wait(match, "Thread context: " + phrase)
            XCTAssertTrue(match.frame.intersects(p.web.frame), "Offscreen context: " + phrase)
        }
        func asWritten(showing content: String) {
            contextText(content)
            // WebKit need not expose the paragraph as one static text label.
            contextText("Sent as written.")
            contextText("No summary yet.")
        }

        asWritten(showing: "No earlier messages")
        p.capture("34-context")
        p.control("Body").tap()
        contextText("Kicking off the mobile pass")
        p.control("Replies").tap()
        asWritten(showing: "I’ll check the numbers.")
        p.back()
        p.exact("Add reaction")
        p.wait(p.web.searchFields.firstMatch, "Emoji picker")
        p.capture("35-emoji")
        p.close()
        for (name, label) in [("36-shares", "Shares"), ("37-linked-issues", "Issues"), ("38-thread-files", "Files")] {
            p.control(label).tap()
            p.capture(name)
            XCTAssertEqual(p.wait(attach, "Reply actions on " + label).frame.maxY, composerEdge, accuracy: 1)
        }
        p.control("Replies").tap()
        p.text("I’ll check the numbers.").tap()
        p.text("No replies yet")
        p.capture("39-subthread")
        XCTAssertEqual(p.wait(attach, "Reply actions on the nested thread").frame.maxY, composerEdge, accuracy: 1)
    }

    @MainActor
    func test07Actions() async throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        p.text("I’ll check the numbers.").press(forDuration: 1)
        p.wait(p.app.buttons["Copy link"].firstMatch, "Reply menu")
        p.capture("40-own-menu")
        p.native("Edit")
        p.wait(p.web.buttons["Cancel"].firstMatch, "Edit in the conversation")
        p.capture("41-edit")
        p.exact("Cancel")
        p.text("I’ll check the numbers.").press(forDuration: 1)
        p.native("Delete")
        p.capture("42-delete")
        p.exact("Cancel")
        try p.checkpoint("actions-complete")
        let origin = try XCTUnwrap(ProcessInfo.processInfo.environment["MOBILE_TEST_ORIGIN"])
        try await p.verifySimulatorAlert(origin)
    }
}

final class ReaderFlow: XCTestCase {
    @MainActor
    func test09Repository() throws {
        let p = Phone(self)
        try p.launch()
        p.projectFiles(captureList: true)
        p.wait(p.button("README.md"), "Readme")
        p.capture("54-folder")
        p.tap("README.md")
        p.text("June campaign")
        p.capture("55-markdown")
        p.more()
        _ = p.menuAction("Save a copy")
        p.capture("56-file-menu")
        p.menuAction("Copy file path").tap()
        p.back()
        p.openAssetsFolder()
        p.tap("Cover.svg")
        p.control("Zoom in")
        p.capture("57-image")
        p.back()
        p.tap("Outline.wav")
        p.text("Outline.wav")
        p.text("0:02")
        p.capture("58-project-audio")
        p.back()
        p.tap("intro.mp4")
        p.waitUntilLoaded()
        let fileMenu = p.wait(p.app.navigationBars.buttons["mobile.action"], "Video loaded")
        XCTAssertTrue(fileMenu.wait(for: \.isEnabled, toEqual: true, timeout: 18))
        p.capture("58-project-video")
        p.back()
        p.tap("안내서.pdf")
        p.wait(p.button("Go to page"), "Read the three-page GitHub sample")
        p.waitUntilLoaded()
        p.capture("58-project-guide")
        p.more()
        p.native("Refresh")
        p.wait(p.button("Go to page"), "Reauthorized document")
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
        p.exact("Campaign.pdf")
        p.wait(p.button("Go to page"), "Open PDF")
        p.waitUntilLoaded()
        p.capture("58-project-pdf")
        p.findInPDF()
        let search = p.wait(p.web.searchFields.firstMatch, "Find in PDF")
        search.tap()
        search.typeText("budget")
        p.text("1 of 2")
        p.capture("60-pdf-find")
        p.exact("Next result")
        p.text("2 of 2")
        p.capture("61-pdf-next")
        p.exact("Close find")
        p.more()
        p.native("Rotate")
        p.wait(p.button("Page 2 of 2"), "Keep the search result page after rotating")
        p.capture("62-pdf-rotate")
    }

    @MainActor
    func test11Data() async throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Data")
        p.wait(p.button("Warehouse"), "Warehouse")
        p.capture("64-data")
        p.tap("Warehouse")
        p.wait(p.button("Monthly revenue"), "Available metrics")
        p.capture("65-database")
        p.tap("sales")
        p.wait(p.button("orders, Table"), "Available tables")
        p.capture("66-schema")
        // Each row has one action, named by its position and pinned key.
        let firstOrder = try await p.openOrders()
        p.capture("67-table")
        firstOrder.tap()
        p.wait(p.button("Customers"), "Open entity from the current row")
        p.capture("68-row")
        p.tap("Customers")
        p.text("1001")
        p.capture("69-entity")
        p.back()
        p.wait(p.button("Customers"), "Return to the row")
        p.back()
        p.wait(firstOrder, "Return to the table")
        p.more()
        p.capture("70-table-menu")
        p.app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.8)).tap()
        p.exact("Filter rows")
        p.capture("71-filter")
        let cancel = p.app.navigationBars.buttons["mobile.back"].firstMatch
        XCTAssertEqual(p.wait(cancel, "Filter close control").label, "Cancel")
        cancel.tap()
        p.exact("Visible columns")
        p.capture("72-columns")
        p.back()
        p.control("Structure").tap()
        p.text("Columns")
        p.capture("73-structure")
        let origin = p.web.coordinate(withNormalizedOffset: CGVector(dx: 0.67, dy: 0.76))
        origin.press(forDuration: 0.08, thenDragTo: origin.withOffset(CGVector(dx: 0, dy: -330)),
                     withVelocity: .slow, thenHoldForDuration: 0.25)
        p.capture("74-column")
        p.back()
        p.back()
        p.tap("Monthly revenue")
        p.waitUntilLoaded()
        p.capture("75-metric")
        p.tap("Group by, Total")
        let region = p.app.descendants(matching: .any).matching(
            NSPredicate(format: "label ==[c] %@", "region")
        ).firstMatch
        p.wait(region, "Group by region").tap()
        p.control("Seoul")
        p.capture("76-grouped")
    }

    @MainActor
    func test12Attachments() throws {
        let p = Phone(self)
        try p.launch()
        // Verify navigation separately from resolving the attachment cards.
        let channel = p.wait(p.web.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@", "# campaign-files")
        ).firstMatch, "Campaign files channel")
        XCTAssertTrue(channel.wait(for: \.isHittable, toEqual: true, timeout: 10))
        let back = p.app.navigationBars.buttons["mobile.back"].firstMatch
        p.openReaderRow(channel, destination: back)
        p.wait(back, "Opened the campaign files channel")
        p.wait(p.button("Campaign.pdf"), "Chat attachments")
        p.capture("58-attachments")
        p.tap("Outline.wav")
        p.text("Outline.wav")
        p.text("0:02")
        p.capture("58-audio")
        p.back()
        p.tap("Campaign notes.md")
        p.text("Campaign notes")
        p.capture("58-attachment-markdown")
        p.more()
        p.menu("Refresh")
        let notice = p.text("Already up to date")
        p.capture("notes-current")
        p.back()
        p.wait(p.button("Campaign notes.md"), "Back at the original post")
        XCTAssertFalse(notice.exists)
        p.capture("notes-post")
        p.tap("Campaign.pdf")
        p.wait(p.button("Go to page"), "PDF in the conversation")
        p.waitUntilLoaded()
        p.capture("59-pdf")
    }
}

// Keep every delivery, restart and workspace transition on one device. CI
// can then isolate these from the long WebKit navigation and reader suite.
final class RecoveryFlow: XCTestCase {
    @MainActor
    func test08Reply() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        let input = p.composer()
        input.tap()
        input.typeText("Please confirm the changes.")
        p.capture("46-draft")
        p.mirror(enabled: true)
        p.capture("47-also-send")
        p.mirror(enabled: false)
        p.exact("Send")
        p.text("Please confirm the changes.")
        let keyboard = p.app.keyboards.firstMatch
        if keyboard.exists {
            p.capture("reply-sent-typing")
            let done = p.app.buttons["Done"].firstMatch
            if done.exists && done.isHittable { done.tap() }
        }
        if keyboard.waitForNonExistence(timeout: 4) {
            p.text("Please confirm the changes.")
            p.capture("52-reply-sent")
        }
        p.app.terminate()
        try p.launch()
        p.capture("77-home-read")
    }

    @MainActor
    func test12PrivateReply() throws {
        let p = Phone(self)
        try p.launch()
        p.timelineDiscussion()
        let field = p.composer()
        field.tap()
        let note = "Check this forecast privately."
        field.typeText(note)
        p.mirror(enabled: true)
        p.toggle("Private", enabled: true)
        p.text("Only you can see this reply.")
        XCTAssertFalse(p.button("Send to thread and").exists)
        p.waitForDraft(note)
        p.capture("private-reply-draft")
        p.app.terminate()
        try p.launch()
        p.timelineDiscussion()
        p.waitForDraft(note)
        p.exact("Send privately")
        p.text(note)
        p.wait(p.web.images["Private, only you"].firstMatch, "Private reply byline")
        let disclosure = p.wait(p.button("1 private thread"), "Author's private reply count")
        p.capture("private-reply-posted")
        disclosure.tap()
        XCTAssertTrue(p.web.images["Private, only you"].firstMatch.waitForNonExistence(timeout: 8))
        p.capture("private-reply-folded")
        p.tap("1 private thread")
        p.text(note)
    }

    @MainActor
    func test13Compose() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        let input = p.composer()
        input.tap()
        input.typeText("Sounds good. I’ll pair with @")
        p.wait(p.button("Mina Kim"), "Mention suggestions")
        p.capture("45-mentions")
        input.typeText("m tomorrow.\nWe can look at the table together.\nThe first column should stay visible.")
        p.capture("48-multiline")
        p.toggle("Formatting", enabled: true)
        p.capture("49-formatting")
        p.toggle("Formatting", enabled: false)
        p.toggle("Issue", enabled: true)
        p.wait(p.button("Send as issue"), "New issue mode")
        p.capture("50-issue-settings")
        p.toggle("Issue", enabled: false)
        p.exact("Attach")
        p.wait(p.app.buttons["Link a project file"].firstMatch, "Project file menu")
        p.capture("43-attach")
        p.menu("Link a project file")
        p.wait(p.button("README.md"), "Files in Dashboard")
        p.capture("44-file-picker")
    }

    @MainActor
    func test13ChannelFilter() throws {
        let p = Phone(self)
        try p.launch()
        p.browse()
        let field = p.wait(p.web.searchFields.firstMatch, "Find a channel")
        field.tap()
        field.typeText("bookkeeping")
        p.text("No channels match")
        p.capture("83-channel-filter")
    }

    @MainActor
    func test13PersonFilter() throws {
        let p = Phone(self)
        try p.launch()
        p.tab("Messages")
        p.native("mobile.action.0")
        let field = p.wait(p.web.textFields["To"].firstMatch, "New message recipients")
        field.tap()
        field.typeText("Mina")
        _ = p.personChoice("Mina Kim")
        p.capture("85-person-filter")
    }

    @MainActor
    func test13ReaderSearch() throws {
        let p = Phone(self)
        try p.launch()
        p.projectFiles()
        let files = p.wait(p.web.searchFields.firstMatch, "Search project")
        files.tap()
        files.typeText("Read")
        p.wait(p.button("README.md"), "Filtered GitHub files")
        p.capture("86-file-filter")
        p.exact("Cancel")
        p.back()
        p.tab("Data")
        p.tap("Warehouse")
        let database = p.wait(p.web.searchFields.firstMatch, "Find a table")
        database.tap()
        database.typeText("orders")
        p.wait(p.button("orders"), "Filtered database tables")
        p.capture("87-data-filter")
    }

    @MainActor
    func test13RestartDuringInterruption() throws {
        // A private draft can survive a previous interrupted test. Exercise
        // public delivery in another thread without touching that draft.
        let p = Phone(self)
        try p.launch()
        p.spacingDiscussion()

        let first = "Retry from the phone after a restart."
        let second = "More to come tomorrow."
        let field = p.composer()
        field.tap()
        p.wait(p.app.keyboards.firstMatch, "Reply keyboard")
        field.typeText(first)
        p.waitForDraft(first)
        let send = p.wait(p.web.buttons["Send"].firstMatch, "Public reply ready to send")
        try p.checkpoint("interrupt")
        send.tap()
        p.wait(p.button("Try again"), "Retry the interrupted message")
        field.tap()
        field.typeText(second)
        p.waitForDraft(second)
        p.app.terminate()
        try p.launch()
        p.spacingDiscussion()
        p.waitForDraft(second)
        let retry = p.wait(p.web.buttons["Try again"].firstMatch, "Retry restored message")
        XCTAssertTrue(retry.wait(for: \.isHittable, toEqual: true, timeout: 8))
        p.capture("outbox-restored")
        retry.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let received = retry.waitForNonExistence(timeout: 12)
        if !received { p.capture("outbox-retry-failed") }
        XCTAssertTrue(received, "The retry must leave the outbox")
        p.text(first)
        p.waitForDraft(second)

    }

    @MainActor
    func test14DarkAppearance() async throws {
        let p = Phone(self)
        try p.launch()
        p.native("mobile.workspace")
        p.native("Settings")
        p.control("Dark").tap()
        p.capture("05-settings-dark")
        p.back()
        p.wait(p.button("discussion"), "Home channel")
        p.capture("03-home-dark")
        p.tab("Messages")
        p.wait(p.button("Anna Park"), "Direct message")
        p.capture("11-directs-dark")
        _ = p.activity()
        p.capture("15-activity-dark")
        p.tab("Data")
        p.wait(p.button("Warehouse"), "Warehouse")
        p.capture("64-data-dark")
        p.tap("Warehouse")
        p.tap("sales")
        _ = try await p.openOrders()
        p.capture("67-table-dark")
        p.back()
        p.back()
        p.back()
        p.assets()
        p.exact("Campaign.pdf")
        p.wait(p.button("Go to page"), "Open PDF")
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
        p.composer().tap()
        p.wait(p.app.keyboards.firstMatch, "Restored multiline draft")
        p.waitForDraft("The first column should stay visible.")
        p.capture("48-multiline-dark")
        // A restored selection may have the right text even if WebKit
        // scrolled the entire viewport above its own visible frame.
        let restored = p.composer()
        let visible = p.web.frame.intersection(p.app.frame)
        let keyboardTop = p.app.keyboards.firstMatch.frame.minY
        XCTAssertTrue(restored.isHittable, "The reopened draft must be reachable")
        XCTAssertGreaterThanOrEqual(restored.frame.minY, max(visible.minY, p.app.navigationBars.firstMatch.frame.maxY) - 1)
        XCTAssertLessThanOrEqual(restored.frame.maxY, min(visible.maxY, keyboardTop) + 1)
        XCTAssertTrue(p.web.buttons["Send"].firstMatch.isHittable)
        restored.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.15)).tap()
        p.waitForDraft("The first column should stay visible.")
        XCTAssertTrue(p.composer().isHittable, "The first line remains visible on refocus")
    }

    @MainActor
    func test14LiveReply() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        p.waitUntilLoaded()
        try p.checkpoint()
        // Faster than the polling interval, without reopening the thread.
        p.text("The schedule is confirmed.")
        p.capture("live-reply-with-parent-draft-dark")
        // Keep the draft on the parent. The two references belong only
        // to a reply to the newly arrived message.
        let latest = p.web.buttons["New replies"].firstMatch
        if latest.exists && latest.isHittable { latest.tap() }
        p.text("The schedule is confirmed.").tap()
        p.wait(p.button("Reply to Anna Park"), "Open the incoming reply as a thread")
        let nested = p.composer()
        nested.tap()
        p.wait(p.app.keyboards.firstMatch, "Nested reply keyboard")
        nested.typeText("Reference for @Anna")
        let person = p.web.buttons.matching(NSPredicate(
            format: "label BEGINSWITH[c] %@", "Anna Park,"
        )).firstMatch
        p.wait(person, "Anna Park in mention results").tap()
        p.exact("Attach")
        p.menu("Link a project file")
        p.tap("README.md")
        p.exact("Send")
        p.text("Reference for")
        p.back()
        p.waitForDraft("The first column should stay visible.")
    }

    @MainActor
    func test14MetadataAfterLink() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        // WebKit can report an aria-haspopup control as a pop-up button.
        // Match the actual issue title and both visible field values across roles.
        let heading = p.web.descendants(matching: .any).matching(NSPredicate(
            format: "label CONTAINS[c] %@", "Redesign the client dashboard"
        )).firstMatch
        p.wait(heading, "Editable dashboard issue").tap()
        p.control("Priority: High").tap()
        p.menuAction("Low").tap()
        p.control("Priority: Low")
        p.control("Status: To-do").tap()
        p.menuAction("Completed").tap()
        p.control("Status: Completed")
        try p.checkpoint("mixed")
        p.exact("Save")
        p.text("pull requests changed")
        p.capture("171-mixed-refusal")
        try p.checkpoint("rejected")
        p.exact("OK")
        p.control("Status: To-do")
        p.control("Priority: Low")
        p.text("Finish this change on a computer.")
        p.capture("172-kept-fields")
        p.exact("Save")
        p.wait(heading, "Return to the issue")
        p.waitForDraft("The first column should stay visible.")
    }

    @MainActor
    func test15ChangeWorkspace() throws {
        let p = Phone(self)
        try p.launch()
        p.native("mobile.workspace")
        p.native("Settings")
        p.control("Use device setting").tap()
        p.back()
        let workspace = p.app.navigationBars.buttons["mobile.workspace"].firstMatch
        let home = p.app.tabBars.buttons["mobile.tab.home"].firstMatch
        p.wait(home, "Home tab")
        let listOrigin = p.wait(p.button("Threads"), "Threads on Home").frame.minY
        let signOut = p.app.alerts["Sign out of Northwind?"].firstMatch
        p.native("mobile.workspace")
        p.native("Sign out")
        p.wait(signOut, "Confirm the selected workspace")
        p.capture("89-sign-out")
        signOut.buttons["Cancel"].tap()
        XCTAssertTrue(signOut.waitForNonExistence(timeout: 5))
        XCTAssertTrue(p.wait(workspace, "Workspace after cancelling").isHittable)
        XCTAssertTrue(p.wait(home, "Tabs after cancelling").isSelected)
        XCTAssertEqual(p.wait(p.button("Threads"), "Still on Home").frame.minY,
                       listOrigin, accuracy: 1)
        p.native("mobile.workspace")
        p.native("Settings")
        p.exact("Sign out")
        p.wait(signOut.buttons["Sign out"], "Confirm sign-out from Settings").tap()
        p.wait(p.web.buttons["Continue"].firstMatch, "Disconnected")
        p.app.terminate()

        try p.launch(alternate: true)
        XCTAssertFalse(p.button("discussion").exists)
        p.tap("general")
        p.text("Campaign review").tap()
        p.text("Attached to this thread")
        let input = p.composer()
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
