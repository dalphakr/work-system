final class PhoneFlow: XCTestCase {
    @MainActor
    func testARetry() throws {
        let p=Phone(self)
        try p.launch()
        p.thread()
        let field=p.composer()
        let body="I will check the June numbers."
        field.tap()
        p.wait(p.app.keyboards.firstMatch,"Keyboard")
        field.typeText(body)
        p.exact("Send")
        p.capture("110-sending")
        let retry=p.wait(p.web.buttons["Try again"].firstMatch,"Retry for this reply")
        p.capture("111-failed-send")
        retry.tap()
        p.text(body)
        XCTAssertTrue(retry.waitForNonExistence(timeout:9))
        p.capture("129-retry-sent")
    }

    @MainActor
    func testBSizeLimit() throws {
        let p=Phone(self)
        try p.launch()
        p.assets()
        p.tap("Too large.pdf")
        p.text("This file is too large to open on mobile")
        p.capture("130-too-large")
    }

    @MainActor
    func testCLargeRecording() throws {
        let p=Phone(self)
        try p.launch()
        p.assets()
        let item = p.wait(p.button("Long recording.wav"),"Recording")
        item.tap()
        let opening = p.web.descendants(matching: .any).matching(
            NSPredicate(format:"label BEGINSWITH %@", "Opening")
        ).firstMatch
        let shown = opening.waitForExistence(timeout: 6)
        print("OPENING_RECORDING", shown, opening.exists ? opening.label : "Not found")
        if !shown { print(p.web.debugDescription.suffix(1300)) }
        p.capture("131-downloading")
        p.back()
        let next = p.wait(p.button("Long recording.wav"),"Reopen this recording")
        let start=Date()
        next.tap()
        let ready=p.web.buttons["Play Long recording.wav"].firstMatch
        if !ready.waitForExistence(timeout:130) {
            p.capture("missing-audio-player")
            print(p.web.debugDescription.suffix(6000))
            XCTFail("Recording did not load")
            return
        }
        let enabled=ready.wait(for:\.isEnabled,toEqual:true,timeout:60)
        XCTAssertTrue(enabled, "Recording is playable")
        print("RECORDING_READY_MS", Int(1000*Date().timeIntervalSince(start)), enabled)
        p.text("Long recording.wav")
        p.capture("132-recording")
        ready.tap()
        let pause = p.wait(p.web.buttons["Pause Long recording.wav"].firstMatch, "Audio playing")
        let elapsed = p.web.staticTexts.matching(NSPredicate(format:"label MATCHES %@", "0:[0-5][1-9]")).firstMatch
        let first = p.wait(elapsed, "Recording position advanced").label
        p.more()
        p.menu("Refresh")
        let notice = p.text("Already up to date")
        p.capture("133-recording-refresh")
        XCTAssertTrue(pause.exists)
        let advanced = p.web.staticTexts.matching(NSPredicate(format:"label MATCHES %@ AND label != %@", "0:[0-5][1-9]", first)).firstMatch
        let later = p.wait(advanced, "Playback continued through refresh").label
        XCTAssertTrue(later > first)
        print("AUDIO_POSITION",first,later)
        p.back()
        p.wait(p.button("Campaign.pdf"),"Return to files")
        XCTAssertFalse(notice.exists)
        XCTAssertTrue(shown,"The opening state should be announced before the player appears.")
    }

    @MainActor
    func testDEditContext() throws {
        let p = Phone(self)
        try p.launch()
        p.thread()
        let draft = "Draft for the team."
        let field = p.composer()
        field.tap()
        p.wait(p.app.keyboards.firstMatch, "Reply keyboard")
        field.typeText(draft)
        p.waitForDraft(draft)
        p.more()
        p.menuAction("View context").tap()
        p.text("Edited by")
        p.capture("context-with-source")
        let edit = p.app.navigationBars.buttons["mobile.action"].firstMatch
        p.wait(edit, "Edit summary").tap()
        let editor = p.web.textViews.firstMatch
        let keyboard = p.app.keyboards.firstMatch
        let automatic = keyboard.waitForExistence(timeout: 4)
        print("SUMMARY_KEYBOARD_ON_EDIT", automatic)
        if !automatic {
            p.capture("context-keyboard-missing")
            p.wait(editor, "Summary field").tap()
        }
        p.wait(keyboard, "Context keyboard")
        p.capture("context-focused")
        let cancel = p.app.navigationBars.buttons["mobile.back"].firstMatch
        XCTAssertEqual(cancel.label, "Cancel")
        p.app.typeText(" Not saved.")
        cancel.tap()
        p.text("Edited by")
        p.wait(edit, "Reopen editor").tap()
        if !keyboard.waitForExistence(timeout: 4) { p.wait(editor, "Summary field").tap() }
        p.wait(keyboard, "Edit keyboard")
        p.app.typeText(" Review it.")
        p.capture("context-draft")
        p.wait(edit, "Save summary").tap()
        p.text("Review it.")
        p.capture("context-saved")
        if ProcessInfo.processInfo.environment["MOBILE_CONTEXT_RESET"] == "1" {
            let prompt = p.app.alerts["Reset the Earlier summary?"].firstMatch
            p.exact("Reset")
            p.wait(prompt, "Current summary reset alert")
            p.capture("context-reset")
            prompt.buttons["Cancel"].tap()
            XCTAssertTrue(prompt.waitForNonExistence(timeout:5))
            p.text("Review it.")
            p.exact("Reset")
            p.wait(prompt, "Reset before a background transition")
            XCUIDevice.shared.press(.home)
            XCTAssertTrue(p.app.wait(for:.runningBackground,timeout:5) || p.app.state == .runningBackgroundSuspended)
            p.app.activate()
            XCTAssertTrue(prompt.waitForNonExistence(timeout:5))
            p.text("Review it.")
            p.exact("Reset")
            p.wait(prompt, "Confirm reset after returning").buttons["Reset"].tap()
            XCTAssertTrue(prompt.waitForNonExistence(timeout:5))
            XCTAssertTrue(p.web.buttons["Reset"].firstMatch.waitForNonExistence(timeout:15))
            p.waitUntilLoaded()
            p.capture("context-restored")
        }
        p.back()
        p.waitForDraft(draft)
        p.capture("context-reply-return")
        XCTAssertTrue(automatic,"Edit must open the keyboard without an extra tap.")
    }
}
