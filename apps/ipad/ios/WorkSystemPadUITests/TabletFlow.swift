import XCTest

/// Test credentials stay in the UI test process. The installed app uses its
/// normal workspace selection, Keychain and authentication paths.
@MainActor final class TabletFlow: XCTestCase {
    private let app = XCUIApplication()
    private var web: XCUIElement { app.webViews.firstMatch }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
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

    private func enter(_ value: String, in field: XCUIElement) {
        field.tap()
        field.typeText(value)
    }

    private func label(_ text: String) -> XCUIElement {
        web.descendants(matching:.any).matching(
            NSPredicate(format:"label CONTAINS[c] %@", text)).firstMatch
    }

    private func reading(_ state: String, source: XCUIElement, reply: XCUIElement) throws {
        try wait(source, state + " channel message", 45)
        try wait(reply, state + " thread reply", 45)
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout:4),
                      "Only a direct request to write should raise the keyboard")
        XCTAssertTrue(reply.frame.intersects(web.frame), "The first reply must be on screen")
        capture(state)
    }

    func testWorkspace() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        let address = try XCTUnwrap(env["PAD_ORIGIN"])
        XCTAssertTrue(address.hasPrefix("http://127.0.0.1:"))
        let account = try XCTUnwrap(env["PAD_EMAIL"])
        let password = try XCTUnwrap(env["PAD_PASSWORD"])
        XCUIDevice.shared.orientation = .landscapeLeft
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let server = try wait(web.textFields.firstMatch, "server address",45)
        capture("01 Connect")
        enter(address, in:server)
        try wait(web.buttons["Continue"].firstMatch, "Continue").tap()
        try wait(app.alerts.firstMatch.buttons["Continue"].firstMatch,"Confirm local address").tap()
        let secure = try wait(web.secureTextFields.firstMatch,"Sign in",45)
        capture("02 Account")
        enter(account, in:try wait(web.textFields.firstMatch,"Email"))
        enter(password, in:secure)
        try wait(web.buttons["Sign in"].firstMatch,"Sign in button").tap()
        let channel = label("discussion")
        try wait(channel,"Project channel",60)
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout:4))
        capture("03 Home")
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
        app.activate()
        try reading("07 Resume", source:source, reply:reply)
        app.terminate()
        app.launch()
        try wait(channel,"Restored account",45)
        try reading("08 Return", source:source, reply:reply)

        // Choose the reply composer in the lower pane, not the channel one.
        XCUIDevice.shared.orientation = .portrait
        let toggles = web.descendants(matching:.any).matching(NSPredicate(format:"label == %@", "Private"))
        try wait(toggles.firstMatch, "Private control")
        let privacy = try XCTUnwrap(toggles.allElementsBoundByIndex
            .filter { $0.isHittable && $0.frame.midY > web.frame.midY }
            .max { $0.frame.midY < $1.frame.midY })
        let input = privacy.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:0.5))
            .withOffset(CGVector(dx:0, dy:-44))
        privacy.tap()
        input.tap()
        try wait(app.keyboards.firstMatch, "Explicit reply keyboard")
        app.typeText("Keep the figures private")
        let send = web.buttons.matching(NSPredicate(format:"label == %@ AND enabled == true", "Send")).firstMatch
        try wait(send, "Enabled Send for the reply")
        capture("09 Write privately")
        send.tap()
        try wait(label("Keep the figures private"), "Saved private reply")
        capture("10 Reply")
    }
}
