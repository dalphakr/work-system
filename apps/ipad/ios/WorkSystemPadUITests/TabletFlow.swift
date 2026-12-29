import UIKit
import XCTest

/// Test credentials stay in the UI test process. The installed app uses its
/// normal workspace selection, Keychain and authentication paths.
@MainActor final class TabletFlow: XCTestCase {
    private let app = XCUIApplication()
    private var web: XCUIElement { app.webViews.firstMatch }

    private func capture(_ name: String, screenshot: XCUIScreenshot? = nil) {
        let attachment = XCTAttachment(screenshot: screenshot ?? XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    // In portrait the channel and thread occupy opposite halves of the screen.
    // Confirm the backgrounds of both in the same frame we keep as evidence.
    private func captureAppearance(_ name: String, dark: Bool) throws {
        let end = Date(timeIntervalSinceNow:24)
        var brightness = [Int]()
        repeat {
            let shot = XCUIScreen.main.screenshot()
            let image = try XCTUnwrap(shot.image.cgImage)
            let sample = try XCTUnwrap(CGContext(data:nil, width:24, height:32, bitsPerComponent:8,
                                                  bytesPerRow:24, space:CGColorSpaceCreateDeviceGray(),
                                                  bitmapInfo:CGImageAlphaInfo.none.rawValue))
            sample.interpolationQuality = .high
            sample.draw(image, in:CGRect(x:0, y:0, width:24, height:32))
            let pixels = try withExtendedLifetime(sample) {
                Data(bytes:try XCTUnwrap(sample.data), count:24 * 32)
            }
            brightness = [pixels.prefix(384), pixels.suffix(384)].map { half in
                half.reduce(0) { $0 + Int($1) } / half.count
            }
            if brightness.allSatisfy({ dark ? $0 < 100 : $0 > 175 }) {
                capture(name, screenshot:shot)
                return
            }
            RunLoop.current.run(until:Date(timeIntervalSinceNow:0.25))
        } while Date() < end
        capture("Unavailable " + name)
        XCTFail("Unexpected pane brightness in " + name + ": " + String(describing:brightness))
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

    // Cold WebKit can deliver the tail of a typing event after typeText
    // returns. Keep focus until the visible address is complete. Never
    // append to a partial field or resubmit credentials on a timeout.
    private func enterAddress(_ value: String, in field: XCUIElement) throws {
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(field.wait(for: \.isHittable, toEqual:true, timeout:10))
        let point = field.coordinate(withNormalizedOffset:CGVector(dx:0.35, dy:0.5))
        point.tap()
        // The last animation of the previous form can consume the first tap.
        // Refocus only an untouched input and never retype a partial value.
        if !keyboard.waitForExistence(timeout:6), field.isHittable,
           (field.value as? String ?? "").isEmpty {
            point.tap()
        }
        try wait(keyboard, "Address keyboard")
        try wait(keyboard.keys.firstMatch, "Address keys")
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
        try enterAddress(address, in:server)
        try wait(web.buttons["Continue"].firstMatch, "Continue").tap()
        try wait(app.alerts.firstMatch.buttons["Continue"].firstMatch,"Confirm local address").tap()
        let secure = try wait(web.secureTextFields.firstMatch,"Sign in",45)
        let email = try wait(web.textFields["Email"].firstMatch, "Email")
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout:8),
                      "Dismiss the server keyboard before entering the account")
        capture("02 Account")
        try enterAddress(account, in:email)
        secure.tap()
        try wait(app.keyboards.firstMatch, "Password keyboard")
        secure.typeText(password)
        let ready = Date(timeIntervalSinceNow:10)
        while (secure.value as? String ?? "").isEmpty && Date() < ready {
            RunLoop.current.run(until: Date(timeIntervalSinceNow:0.2))
        }
        XCTAssertFalse((secure.value as? String ?? "").isEmpty, "Password present before submitting")
        try wait(web.buttons["Sign in"].firstMatch,"Sign in button").tap()
        let channel = label("discussion")
        try wait(channel,"Project channel",60)
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout:4))
        capture("03 Home")
        let files = web.buttons["Project Files"].firstMatch
        try wait(files,"Project Files",45).tap()
        let git = web.buttons["Git"].firstMatch
        try wait(git, "Git project action").tap()
        try wait(label("Link local folder"), "Link local folder").tap()
        try wait(label("Choose existing folder"), "Existing checkout").tap()
        let picker = try wait(web.buttons["Choose folder"].firstMatch, "Choose folder")
        XCTAssertTrue(picker.wait(for:\.isEnabled,toEqual:true,timeout:6))
        capture("15 Use a working copy")
        picker.tap()
        let elements = app.descendants(matching:.any)
        let project = elements.matching(NSPredicate(format:"label BEGINSWITH[c] %@", "Campaign")).firstMatch
        if !project.waitForExistence(timeout:7) {
            capture("16 Files picker first visit")
            let welcome = app.buttons["Continue"].firstMatch
            if welcome.exists && welcome.isHittable { welcome.tap() }
            for section in ["Browse", "On My iPad", "Work System"] {
                if project.exists { break }
                let destination = elements.matching(NSPredicate(format:"label == %@",section)).firstMatch
                if destination.waitForExistence(timeout:3) && destination.isHittable { destination.tap() }
            }
        }
        try wait(project, "Campaign folder", 16)
        capture("17 On My iPad")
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
        let text = try wait(web.textViews.firstMatch, "Commit message")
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
        NSLog("PAD_TEST_DARK")
        try wait(label("Stage draft.md"),"Show the pending draft")
        RunLoop.current.run(until:Date(timeIntervalSinceNow:4))
        capture("22 After appearance change")
        app.terminate()
        app.launch()
        try wait(label("Switch branch, main"),"Reopen linked copy",60)
        try wait(label("Stage draft.md"),"Local draft survived")
        capture("23 Reopened repository")
        NSLog("PAD_TEST_LIGHT")
        let row = web.descendants(matching:.any).matching(NSPredicate(format:"label == %@", "README.md")).firstMatch
        try wait(row, "README in the project sidebar",20).tap()
        let sentence = label("Review the June budget")
        if !sentence.waitForExistence(timeout:20) {
            capture("24 Delayed file")
            let again=web.buttons["Try again"].firstMatch
            if again.exists && again.isHittable { again.tap() }
        }
        let paragraph = try wait(sentence, "Built-in document", 35)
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
