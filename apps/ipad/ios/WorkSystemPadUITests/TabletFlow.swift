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
        let channel = web.descendants(matching:.any).matching(
            NSPredicate(format:"label CONTAINS[c] %@", "discussion")).firstMatch
        try wait(channel,"Project channel",60)
        capture("03 Home")
        channel.tap()
        let issue = web.descendants(matching:.any).matching(
            NSPredicate(format:"label CONTAINS[c] %@", "Redesign the client dashboard")).firstMatch
        try wait(issue,"Issue")
        capture("04 Channel")
        issue.tap()
        let reply = web.descendants(matching:.any).matching(
            NSPredicate(format:"label CONTAINS[c] %@", "The table can stay above")).firstMatch
        try wait(reply,"Thread reply")
        capture("05 Thread")
        XCUIDevice.shared.orientation = .portrait
        try wait(reply,"Thread after rotation")
        capture("06 Portrait")
        app.terminate()
        app.launch()
        try wait(channel,"Restored account",45)
        capture("07 Return")
    }
}
