import XCTest

/// The test host runs a disposable server on the same Mac as the iPhone simulator.
final class PhoneFlow: XCTestCase {
    @MainActor
    func testWorkspace() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        func capture(_ name: String) {
            let image = XCTAttachment(screenshot: app.screenshot())
            image.name = name
            image.lifetime = .keepAlways
            add(image)
        }
        func wait(_ element: XCUIElement, _ name: String) -> XCUIElement {
            let ok = element.waitForExistence(timeout: 16)
            if !ok {
                capture("Missing " + name)
                print(app.debugDescription)
            }
            XCTAssertTrue(ok, name)
            return element
        }
        let web = app.webViews.firstMatch
        _ = wait(web, "Bundled workspace")
        let address = wait(web.textFields.firstMatch, "Workspace address")
        capture("Connect")
        let env = ProcessInfo.processInfo.environment
        guard let origin = env["MOBILE_TEST_ORIGIN"], origin.hasPrefix("http://127.0.0.1:"),
              let password = env["MOBILE_TEST_PASSWORD"] else { throw XCTSkip("Run the simulator suite with the workspace fixture.") }
        address.tap()
        address.typeText(origin)
        wait(web.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "I trust this network")).firstMatch,
             "Local network confirmation").tap()
        wait(web.buttons["Continue"], "Continue").tap()
        let email = wait(web.textFields.firstMatch, "Email")
        email.tap()
        email.typeText("owner@example.test")
        let field = wait(web.secureTextFields.firstMatch, "Password")
        field.tap()
        field.typeText(password)
        wait(web.buttons["Sign in"], "Sign in").tap()
        _ = wait(app.tabBars.firstMatch, "System tab bar")
        let channel = wait(web.buttons.matching(NSPredicate(format:"label CONTAINS[c] %@", "general")).firstMatch, "General")
        capture("Home")
        wait(app.navigationBars.buttons["mobile.workspace"], "Workspace menu").tap()
        _ = wait(app.buttons["Settings"].firstMatch, "Settings")
        capture("Workspace menu")
        app.buttons["Settings"].firstMatch.tap()
        _ = wait(web.buttons["Upload photo"].firstMatch, "Account")
        wait(app.navigationBars.buttons["mobile.back"], "Back").tap()
        _ = wait(channel, "General")
        channel.tap()
        _ = wait(web.staticTexts.matching(NSPredicate(format:"label CONTAINS %@", "Campaign review")).firstMatch, "Incoming message")
        capture("Channel")
        wait(app.navigationBars.buttons["mobile.action"], "Channel menu").tap()
        _ = wait(app.buttons["Members"].firstMatch, "Members")
        capture("Channel menu")
        app.buttons["Members"].firstMatch.tap()
        wait(web.buttons["Close"].firstMatch, "Close").tap()
        let post = wait(web.staticTexts.matching(NSPredicate(format:"label CONTAINS %@", "Campaign review")).firstMatch, "Thread")
        post.press(forDuration: 1)
        _ = wait(app.buttons["Copy link"].firstMatch, "Message menu")
        capture("Context menu")
        app.buttons["Copy link"].firstMatch.tap()
        post.tap()
        _ = wait(web.staticTexts.matching(NSPredicate(format:"label CONTAINS %@", "Attached to this thread")).firstMatch, "Reply")
        capture("Thread")
        let input = wait(web.textViews.firstMatch, "Write a reply")
        input.tap()
        input.typeText("Sent from the iPhone simulator")
        capture("Composer")
        wait(web.buttons["Send"].firstMatch, "Send").tap()
        _ = wait(web.staticTexts.matching(NSPredicate(format:"label CONTAINS %@", "Sent from the iPhone simulator")).firstMatch, "Server response")
        wait(app.navigationBars.buttons["mobile.action"], "Thread menu").tap()
        _ = wait(app.buttons["Save for later"].firstMatch, "Save for later")
        capture("Thread actions")
        app.buttons["Save for later"].firstMatch.tap()
        wait(app.navigationBars.buttons["mobile.back"], "Back to channel").tap()
        wait(app.navigationBars.buttons["mobile.back"], "Back to workspace").tap()
        wait(app.tabBars.buttons["Files"], "Files").tap()
        _ = wait(web.buttons.matching(NSPredicate(format:"label CONTAINS %@", "Project flow")).firstMatch, "Project files")
        capture("Files")
        wait(app.tabBars.buttons["Data"], "Data").tap()
        capture("Data")
        app.terminate()
        app.launch()
        _ = wait(app.navigationBars.buttons["mobile.workspace"], "Restored session")
        capture("Signed in")
    }
}
