import UIKit
import XCTest

/// Test credentials stay in the UI test process. The installed app uses its
/// normal workspace selection, Keychain and authentication paths.
@MainActor final class TabletFlow: XCTestCase {
    private let app = XCUIApplication()
    private var web: XCUIElement { app.webViews.firstMatch }

    private func capture(_ name: String, screenshot: XCUIScreenshot? = nil) {
        autoreleasepool {
            let attachment = XCTAttachment(screenshot: screenshot ?? XCUIScreen.main.screenshot())
            attachment.name = name
            attachment.lifetime = .keepAlways
            add(attachment)
        }
    }

    // In portrait the channel and thread occupy opposite halves of the screen.
    // AX can retain labels over a blank WebKit surface. Check the actual
    // frame, excluding the system bar, sidebar and pane edges. Each pane
    // must contain foreground detail as well as the expected background.
    private func captureAppearance(_ name: String, dark: Bool) throws {
        let end = Date(timeIntervalSinceNow:24)
        var samples = [(mean: Int, ink: Int)]()
        repeat {
            let shot = XCUIScreen.main.screenshot()
            let image = try XCTUnwrap(shot.image.cgImage)
            let width = 256, height = 360
            let sample = try XCTUnwrap(CGContext(data:nil, width:width, height:height, bitsPerComponent:8,
                                                  bytesPerRow:width, space:CGColorSpaceCreateDeviceGray(),
                                                  bitmapInfo:CGImageAlphaInfo.none.rawValue))
            sample.interpolationQuality = .high
            sample.draw(image, in:CGRect(x:0, y:0, width:width, height:height))
            samples = try withExtendedLifetime(sample) {
                let pixels = try XCTUnwrap(sample.data).assumingMemoryBound(to: UInt8.self)
                return [0, height / 2].map { offset in
                    var sum = 0, ink = 0, count = 0
                    for y in (offset + 30)..<(offset + height / 2 - 22) {
                        for x in 40..<(width - 12) {
                            let p = Int(pixels[y * width + x])
                            sum += p
                            if dark ? p > 85 : p < 180 { ink += 1 }
                            count += 1
                        }
                    }
                    return (sum / count, ink)
                }
            }
            if samples.allSatisfy({ $0.ink >= 64 && (dark ? $0.mean < 100 : $0.mean > 175) }) {
                capture(name, screenshot:shot)
                return
            }
            RunLoop.current.run(until:Date(timeIntervalSinceNow:0.25))
        } while Date() < end
        capture("Unavailable " + name)
        XCTFail("Blank pane or wrong appearance in " + name + ": " + String(describing:samples))
        throw Failure.unavailable
    }

    @discardableResult
    private func wait(_ element: XCUIElement, _ state: String, _ seconds: Double = 25,
                      file: StaticString = #filePath, line: UInt = #line) throws -> XCUIElement {
        if !element.waitForExistence(timeout:seconds) {
            capture("Unavailable " + state)
            XCTFail("Missing " + state, file:file, line:line)
            throw Failure.unavailable
        }
        return element
    }

    private enum Failure: Error { case unavailable }

    private func waitForInputArea(_ field: XCUIElement) throws {
        let deadline = Date(timeIntervalSinceNow: 15)
        repeat {
            if field.exists {
                let bounds = field.frame
                if !bounds.isEmpty, !bounds.isInfinite, bounds.intersects(web.frame), field.isHittable {
                    return
                }
            }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.25))
        } while Date() < deadline
        capture("Unavailable address input area")
        XCTFail("The address field has no visible input area")
        throw Failure.unavailable
    }

    // Cold WebKit can deliver the tail of a typing event after typeText
    // returns. Keep focus until the visible address is complete. Never
    // append to a partial field or resubmit credentials on a timeout.
    private func enterAddress(_ value: String, in field: XCUIElement) throws {
        let keyboard = app.keyboards.firstMatch
        try waitForInputArea(field)
        // WebKit can expose the placeholder as the empty field's AX value.
        // Compare the same form before and after focus, not the value to "".
        let initial = field.value as? String
        field.coordinate(withNormalizedOffset:CGVector(dx:0.35, dy:0.5)).tap()
        let keys = keyboard.keys.firstMatch
        let usable = keyboard.waitForExistence(timeout:8) && keys.waitForExistence(timeout:5)
        if !usable, field.exists, (field.value as? String) == initial {
            // A cold launch can consume the first touch. No text or
            // credentials have been sent. Reacquire the field's hit point.
            try waitForInputArea(field)
            field.tap()
        }
        try wait(keyboard, "Address keyboard")
        try wait(keys, "Address keys")
        field.typeText(value)
        let filled = web.textFields.matching(NSPredicate(format:"value == %@", value)).firstMatch
        try wait(filled, "Complete address", 15)
    }

    private func label(_ text: String) -> XCUIElement {
        web.descendants(matching:.any).matching(
            NSPredicate(format:"label CONTAINS[c] %@", text)).firstMatch
    }

    private func reading(_ state: String, source: XCUIElement, reply: XCUIElement,
                         dark: Bool? = nil) throws {
        try wait(source, state + " channel message", 45)
        try wait(reply, state + " thread reply", 45)
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout:4),
                      "Only a direct request to write should raise the keyboard")
        XCTAssertTrue(reply.frame.intersects(web.frame), "The first reply must be on screen")
        if let dark { try captureAppearance(state, dark:dark) }
        else { capture(state) }
    }

    func testWorkspace() async throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        let suite = try XCTUnwrap(env["PAD_TEST_SUITE"])
        XCTAssertTrue(["all", "conversations", "project"].contains(suite))
        let address = try XCTUnwrap(env["PAD_ORIGIN"])
        XCTAssertTrue(address.hasPrefix("http://127.0.0.1:"))
        let account = try XCTUnwrap(env["PAD_EMAIL"])
        let password = try XCTUnwrap(env["PAD_PASSWORD"])
        XCUIDevice.shared.orientation = .landscapeLeft
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let opening = app.staticTexts["Opening workspace…"].firstMatch
        if suite != "project" && opening.exists { capture("00 Opening") }
        let server = try wait(web.textFields.firstMatch, "server address",45)
        if !opening.waitForNonExistence(timeout:10) {
            capture("Unavailable opening handoff")
            XCTFail("The opening view covered the server form")
            throw Failure.unavailable
        }
        let showLogin = suite != "project"
        if showLogin {
            try waitForInputArea(server)
            capture("01 Connect")
        }
        try enterAddress(address, in:server)
        try wait(web.buttons["Continue"].firstMatch, "Continue").tap()
        try wait(app.alerts.firstMatch.buttons["Continue"].firstMatch,"Confirm local address").tap()
        let secure = try wait(web.secureTextFields.firstMatch,"Sign in",45)
        let email = try wait(web.textFields["Email"].firstMatch, "Email")
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout:8),
                      "Dismiss the server keyboard before entering the account")
        if showLogin { capture("02 Account") }
        try enterAddress(account, in:email)
        secure.tap()
        try wait(app.keyboards.firstMatch, "Password keyboard")
        secure.typeText(password)
        let ready = Date(timeIntervalSinceNow:10)
        while (secure.value as? String ?? "").isEmpty && Date() < ready {
            try await Task.sleep(for: .milliseconds(200))
        }
        XCTAssertFalse((secure.value as? String ?? "").isEmpty, "Password present before submitting")
        try wait(web.buttons["Sign in"].firstMatch,"Sign in button").tap()
        let channel = label("discussion")
        try wait(channel,"Project channel",60)
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout:4))
        if suite != "project" {
            capture("03 Home")
            try await verifyConversation(channel, at:address)
        }
        if suite != "conversations" {
            try await verifySharedTable(address)
            try verifyWorkingCopy()
        }
    }

    #if targetEnvironment(simulator)
    private func alertCheckpoint(_ step: String, at origin: String) async throws -> Int {
        let url = try XCTUnwrap(URL(string: origin + "/api/commands/simulator." + step))
        guard url.scheme == "http", url.host == "127.0.0.1" else { throw URLError(.badURL) }
        let timeout: TimeInterval = step == "readyForPermission" ? 85 : 20
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.setValue("alert", forHTTPHeaderField: "X-XCTest")
        let (_, response) = try await URLSession.shared.data(for: request)
        return try XCTUnwrap(response as? HTTPURLResponse).statusCode
    }

    private func verifyNotificationPermission(at origin: String) async throws {
        let checked = try await alertCheckpoint("readyForPermission", at: origin)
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
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10))
    }

    private func verifyTerminatedAlert(at origin: String) async throws {
        app.terminate()
        XCTAssertTrue(app.wait(for: .notRunning, timeout: 10))

        let sent = try await alertCheckpoint("alert", at: origin)
        XCTAssertEqual(sent, 200)
        let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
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
    }
    #endif

    private func checkpoint(_ step: String, at origin: String, timeout: TimeInterval = 15) async throws {
        let url = try XCTUnwrap(URL(string: origin + "/api/commands/simulator." + step))
        guard url.scheme == "http", url.host == "127.0.0.1" else { throw URLError(.badURL) }
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.setValue("ipad", forHTTPHeaderField: "X-XCTest")
        // Only observation requests may be polled. Never repeat an action.
        let waiting = step.hasPrefix("wait")
        let deadline = ContinuousClock.now + .seconds(step == "waitRows" ? 105 : 60)
        repeat {
            do {
                let (_, response) = try await URLSession.shared.data(for: request)
                let status = (response as? HTTPURLResponse)?.statusCode
                if status == 204 { return }
                if !waiting || status != 202 { break }
            } catch let error as URLError where waiting &&
                (error.code == .timedOut || error.code == .networkConnectionLost) {
                // A saturated simulator can interrupt this read-only probe.
                // It must still retrieve the original result before the deadline.
            }
            try await Task.sleep(for: .seconds(1))
        } while ContinuousClock.now < deadline
        capture("Unavailable server checkpoint " + step)
        XCTFail("Missing iPad server checkpoint: " + step)
        throw Failure.unavailable
    }

    private func verifyConversation(_ channel: XCUIElement, at address: String) async throws {
        channel.tap()
        let issue = label("Redesign the client dashboard")
        let source = label("Can you review the timeline before Friday?")
        try wait(issue,"Issue")
        try wait(source,"Second channel post")
        capture("04 Channel")
        issue.tap()
        let reply = label("The table can stay above")
        try reading("05 Thread", source:source, reply:reply)
        XCUIDevice.shared.orientation = .portrait
        try reading("06 Portrait", source:source, reply:reply)
        XCUIDevice.shared.press(.home)
        // Resuming reconnects the event stream and revalidates both locations.
        // Wait for the fresh access check before inspecting the visible reply.
        try await checkpoint("watchResume", at:address)
        app.activate()
        try await checkpoint("waitResume", at:address)
        try reading("07 Resume", source:source, reply:reply)
        app.terminate()
        XCTAssertTrue(app.wait(for: .notRunning, timeout: 10))
        // Use the normal cold restore of the authenticated thread. The
        // permission prompt must clear before checking both restored panes.
        #if targetEnvironment(simulator)
        var verifyAlert = false
        if ProcessInfo.processInfo.environment["PAD_TEST_SUITE"] == "conversations" {
            let armed = try await alertCheckpoint("arm", at: address)
            XCTAssertTrue(armed == 200 || armed == 204)
            verifyAlert = armed == 200
        }
        #endif
        app.launch()
        #if targetEnvironment(simulator)
        if verifyAlert { try await verifyNotificationPermission(at: address) }
        #endif
        try wait(channel,"Restored account",45)
        try reading("08 Return", source:source, reply:reply, dark:false)

        // Choose the reply composer in the lower pane, not the channel one.
        let toggles = web.switches.matching(NSPredicate(format:"label == %@", "Private"))
        try wait(toggles.firstMatch, "Private control")
        let bounds = web.frame
        let privacy = try XCTUnwrap(toggles.allElementsBoundByIndex
            .filter { bounds.contains($0.frame) && $0.frame.midY > bounds.midY }
            .max { $0.frame.midY < $1.frame.midY })
        XCTAssertTrue(privacy.wait(for: \.isHittable, toEqual: true, timeout: 10))
        privacy.tap()
        let input = privacy.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:0.5))
            .withOffset(CGVector(dx:0, dy:-44))
        input.tap()
        try wait(app.keyboards.firstMatch, "Explicit reply keyboard")
        app.typeText("Keep the figures private")
        let send = web.buttons.matching(NSPredicate(format:"label == %@ AND enabled == true", "Send")).firstMatch
        try wait(send, "Enabled Send for the reply")
        let recent = label("check the numbers.")
        let contextVisible = recent.wait(for: \.isHittable, toEqual:true, timeout:8)
        capture("09 Write privately")
        XCTAssertTrue(contextVisible, "The last reply should stay above the keyboard")
        send.tap()
        let own = label("Keep the figures private")
        let savedVisible = own.wait(for: \.isHittable, toEqual:true, timeout:12)
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout:5))
        capture("10 My private reply")
        XCTAssertTrue(savedVisible, "The author should see the private reply after sending")
        try wait(label("1 private thread"), "Private disclosure").tap()
        XCTAssertTrue(own.waitForNonExistence(timeout:6))
        capture("11 Folded reply")
        // Wait for the host's simctl command before starting the independent
        // pixel check. A log marker alone can arrive after the capture.
        try await checkpoint("dark", at:address, timeout:50)
        try reading("11 Dark while open", source:source, reply:reply, dark:true)
        app.terminate()
        app.launch()
        let opening = app.staticTexts["Opening workspace…"].firstMatch
        if opening.exists { capture("12 Opening in dark mode") }
        try reading("12 Restored in dark mode", source:source, reply:reply, dark:true)
        try await checkpoint("light", at:address, timeout:50)
        try reading("12 Back to light", source:source, reply:reply, dark:false)
        // A transient banner or an open Notification Center can intercept
        // touches. Leave SpringBoard for the final, terminated-app check.
        #if targetEnvironment(simulator)
        if verifyAlert { try await verifyTerminatedAlert(at: address) }
        #endif
    }

    private func verifySharedTable(_ address: String) async throws {
        XCUIDevice.shared.orientation = .portrait
        try await checkpoint("watchRows", at:address)
        // Exercise the same scheme as the Open Work System button on a
        // workspace landing page. Only a synthetic loopback URL is used.
        var link = try XCTUnwrap(URLComponents(string:"worksystem://open"))
        link.queryItems = [URLQueryItem(name:"url", value:address + "/data/workspace/schemas/sales/tables/orders")]
        app.open(try XCTUnwrap(link.url))
        // The disposable server uses local HTTP, so Work System asks for LAN confirmation.
        let consent = try wait(app.alerts.firstMatch.buttons["Continue"].firstMatch, "Confirm shared local address", 45)
        XCTAssertTrue(consent.wait(for: \.isHittable, toEqual: true, timeout: 10))
        consent.tap()
        // The server signal only starts the UI checks. Still require a visible
        // row and open the editor through its actual button on this visit.
        try await checkpoint("waitRows", at:address)
        let add = try wait(web.buttons["Insert row"].firstMatch, "Linked table actions", 55)
        try wait(label("1001"), "First order")
        capture("13 Table from a shared link")
        add.tap()
        try wait(label("Insert row into orders"), "Edit the linked table")
        capture("14 Insert row")
        try wait(web.buttons["Cancel"].firstMatch, "Leave the sample data unchanged").tap()
    }

    // Exercise the Files app's real folder picker and persisted bookmark.
    // The shell script independently verifies the resulting Git history.
    private func verifyWorkingCopy() throws {
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout:8))
        XCUIDevice.shared.orientation = .landscapeLeft
        let files = web.buttons["Project Files"].firstMatch
        try wait(files,"Project Files",45).tap()
        // Rotation and loading the file tree both move the project actions.
        // Wait for the real tap target, then for the initial access check.
        let git = try wait(web.buttons["Git"].firstMatch, "Git project action")
        XCTAssertTrue(git.wait(for:\.isHittable, toEqual:true, timeout:10))
        git.tap()
        let link = try wait(label("Link local folder"), "Link local folder", 55)
        link.tap()
        try wait(label("Choose existing folder"), "Existing checkout").tap()
        let picker = try wait(web.buttons["Choose folder"].firstMatch, "Choose folder")
        XCTAssertTrue(picker.wait(for:\.isEnabled,toEqual:true,timeout:6))
        capture("15 Use a working copy")
        picker.tap()
        let elements = app.descendants(matching:.any)
        let project = elements.matching(NSPredicate(format:"label BEGINSWITH[c] %@", "Campaign")).firstMatch
        // On a fresh Files provider, iPadOS can start one level above
        // Documents, then index the app folder after the sidebar appears.
        // Follow only visible picker destinations, including labels with
        // item counts. Never press Open until Campaign itself was entered.
        _ = project.waitForExistence(timeout:5)
        let applicationFolder = elements.matching(NSPredicate(
            format:"label == %@ OR label BEGINSWITH[c] %@", "Work System", "Work System,")).firstMatch
        let browse = app.buttons["Browse"].firstMatch
        let local = elements.matching(NSPredicate(format:"label == %@", "On My iPad")).firstMatch
        let welcome = app.buttons["Continue"].firstMatch
        let deadline = Date(timeIntervalSinceNow:45)
        var visited = Set<String>()
        while !project.exists && Date() < deadline {
            let steps = [("welcome", welcome), ("documents", applicationFolder),
                         ("local", local), ("browse", browse)]
            if let (step, item) = steps.first(where: { name, element in
                !visited.contains(name) && element.exists && element.isHittable
            }) {
                if project.exists { break }
                item.tap()
                visited.insert(step)
                if step == "documents" { break }
                if step == "local" { visited.insert("browse") }
            } else {
                RunLoop.current.run(until:Date(timeIntervalSinceNow:0.3))
            }
        }
        try wait(project, "Campaign folder", 20)
        XCTAssertTrue(project.wait(for:\.isHittable, toEqual:true, timeout:8))
        capture("16 On My iPad")
        project.tap()
        let open = app.buttons.matching(NSPredicate(format:"label IN %@ AND enabled == true", ["Open", "Choose", "Done", "Select Folder"])).firstMatch
        try wait(open,"Accept folder",12)
        capture("18 Select a local folder")
        open.tap()
        let accept = web.buttons["Link folder"].firstMatch
        try wait(accept, "Link confirmed path")
        XCTAssertTrue(accept.wait(for:\.isEnabled,toEqual:true,timeout:20))
        capture("19 Granted folder")
        accept.tap()
        try wait(label("Switch branch, main"),"Local Git status",45)
        let chosen = try wait(label("Stage README.md"), "Stage the README")
        capture("20 Local changes")
        chosen.tap()
        let hint = "Describe the selected changes"
        let message = web.textViews.matching(NSPredicate(
            format:"label IN %@ OR value == %@ OR placeholderValue == %@",
            ["Commit message", hint], hint, hint)).firstMatch
        let text = try wait(message, "Commit message")
        text.tap()
        try wait(app.keyboards.firstMatch, "Commit keyboard")
        text.typeText("docs: confirm the June schedule")
        let commit = try wait(web.buttons["Commit"].firstMatch,"Record on iPad")
        XCTAssertTrue(commit.wait(for:\.isEnabled, toEqual:true, timeout:15))
        capture("21 Commit one file")
        commit.tap()
        XCTAssertTrue(chosen.waitForNonExistence(timeout:20))
        try wait(label("Stage draft.md"),"Uncommitted edit remains")
        capture("22 Local commit")
        app.terminate()
        app.launch()
        try wait(label("Switch branch, main"),"Reopen linked copy",60)
        try wait(label("Stage draft.md"),"Local draft survived")
        capture("23 Reopened repository")
        let row = web.descendants(matching:.any).matching(NSPredicate(format:"label == %@", "README.md")).firstMatch
        try wait(row, "README in the project sidebar",20).tap()
        let paragraph = try wait(label("Review the June budget"), "Built-in Markdown document", 55)
        capture("24 Open Markdown")
        paragraph.tap()
        try wait(app.keyboards.firstMatch, "File keyboard")
        app.typeText("updated ")
        try wait(label("updated"), "Text in the document")
        capture("25 Write in Markdown")
        git.tap()
        try wait(label("Stage README.md"),"Edit visible in Git",35)
        capture("26 Edited working copy")
    }
}
