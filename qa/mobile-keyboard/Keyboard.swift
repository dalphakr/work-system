final class PhoneFlow: XCTestCase {
    @MainActor
    func record(_ name: String) throws {
        let server = try XCTUnwrap(ProcessInfo.processInfo.environment["MOBILE_MOTION"])
        guard server.hasPrefix("http://127.0.0.1:") else { throw URLError(.badURL) }
        let url = try XCTUnwrap(URL(string: server + "/" + name))
        let complete = expectation(description: "Simulator recording " + name)
        URLSession.shared.dataTask(with: url) { _, response, error in
            XCTAssertNil(error)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
            complete.fulfill()
        }.resume()
        wait(for: [complete], timeout: 50)
    }

    @MainActor
    func testHangulInput() throws {
        let phone = Phone(self)
        try phone.launch()
        phone.thread()
        let app = phone.app
        let input = phone.composer()
        try record("open")
        input.tap()
        phone.wait(app.keyboards.firstMatch, "Reply keyboard")
        phone.capture("00-english")
        try record("stop")
        let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
        settings.launch()
        func settle() { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.85)) }
        func row(_ labels: [String], scroll: Int = 3) throws {
            settle()
            let match = NSPredicate(format: "label IN %@ OR identifier IN %@ OR label BEGINSWITH %@", labels, labels, labels[0] + ",")
            for i in 0...scroll {
                for candidates in [settings.cells, settings.buttons, settings.staticTexts] {
                    let element = candidates.matching(match).firstMatch
                    if element.exists && element.isHittable {
                        element.tap()
                        return
                    }
                }
                if i < scroll { settings.swipeUp(); settle() }
            }
            phone.capture("settings-missing-" + labels[0])
            print(settings.debugDescription.suffix(18000))
            XCTFail("Missing settings control " + labels[0])
            throw NSError(domain: "Keyboard configuration", code: 1)
        }
        try row(["General", "GeneralSettings"])
        try row(["Keyboard", "KeyboardSettings"])
        let keyboards = settings.cells.matching(identifier: "KEYBOARDS").firstMatch
        phone.wait(keyboards, "Keyboard management row").tap()
        settle()
        phone.capture("01-keyboards")
        if !settings.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Korean")).firstMatch.exists {
            try row(["Add New Keyboard…", "Add New Keyboard...", "Add New Keyboard", "Add New Keyboard… "])
            settle()
            let search = settings.searchFields.firstMatch
            if search.exists && search.isHittable {
                search.tap()
                search.typeText("Korean")
            }
            phone.capture("02-candidates")
            try row(["Korean", "Korean (Republic of Korea)", "한국어"], scroll: 12)
            settle()
            phone.capture("02-select")
            let add = settings.buttons["Done"].firstMatch
            if add.exists {
                if !add.isEnabled { try row(["Standard", "2-Set", "Korean - Standard", "Standard Korean"]) }
                phone.wait(add, "Add keyboard").tap()
            }
            settle()
            if settings.buttons["Keep English"].firstMatch.exists { settings.buttons["Keep English"].firstMatch.tap() }
            phone.capture("03-configured")
        }
        app.activate()
        phone.wait(input, "Return to the reply")
        if !app.keyboards.firstMatch.waitForExistence(timeout: 2) { input.tap() }
        phone.wait(app.keyboards.firstMatch, "Software keyboard after resume")
        var keyboard: XCUIElement { app.keyboards.firstMatch }
        func key(_ labels: [String]) -> XCUIElement {
            keyboard.descendants(matching: .any).matching(
                NSPredicate(format: "label IN %@ OR identifier IN %@", labels, labels)
            ).firstMatch
        }
        for index in 0...3 {
            settle()
            // On iOS 26, the keys exist in the UI tree under the initial
            // bilingual layout prompt, but are not yet receiving touches.
            let intro = app.staticTexts["Type Korean and English"].firstMatch
            if intro.exists {
                phone.capture("04-choose-keyboard")
                phone.wait(app.buttons["Continue"].firstMatch, "Enable bilingual keyboard").tap()
                XCTAssertTrue(intro.waitForNonExistence(timeout: 8))
                settle()
            }
            phone.capture("04-cycle-" + String(index))
            if key(["ㅎ", "히읗"]).exists { break }
            if index == 3 { break }
            let globe = app.descendants(matching: .any).matching(
                NSPredicate(format: "label CONTAINS[c] %@ OR identifier == %@ OR label == %@", "next keyboard","Next keyboard", "Switch Keyboard")
            ).firstMatch
            if !globe.exists {
                print(keyboard.debugDescription.suffix(17000))
                print(app.buttons.debugDescription.suffix(3600))
                break
            }
            globe.tap()
        }
        // Installing an input source while returning to an active text view
        // can lose the first key. Exercise ordinary typing on a clean launch
        // once the one-time bilingual keyboard setup has completed.
        app.terminate()
        try phone.launch()
        phone.thread()
        let editor = phone.composer()
        editor.tap()
        phone.wait(keyboard, "Installed keyboard")
        settle()
        phone.capture("04-fresh")
        print(keyboard.debugDescription.suffix(12500))
        let last = phone.text("I’ll check the numbers.")
        print("FOLLOW_START", last.frame, editor.frame)
        try record("return")
        let keys: [([String], String)] = [
            (["ㅎ","히읗"], "ㅎ"), (["ㅏ","아"],"하"), (["ㄴ","니은"],"한"),
            (["delete","Delete","삭제","지우기"],"하"), (["ㄴ","니은"],"한"),
            (["ㄱ","기역"],"한ㄱ"), (["ㅡ","으"],"한그"), (["ㄹ","리을"],"한글"),
        ]
        for (i, step) in keys.enumerated() {
            let item = key(step.0)
            guard item.exists else {
                phone.capture("missing-key-" + String(i))
                print(keyboard.debugDescription.suffix(12500))
                XCTFail("Missing key " + step.0[0])
                return
            }
            item.tap()
            let until = Date(timeIntervalSinceNow: 3)
            while Date() < until && !(editor.value as? String ?? "").contains(step.1) {
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.12))
            }
            settle()
            phone.capture("05-compose-" + String(i))
            let actual = editor.value as? String
            let itemFrame = last.frame
            let draftFrame = editor.frame
            print("FOLLOW_STEP", i, "reply", itemFrame, "draft", draftFrame)
            XCTAssertLessThanOrEqual(itemFrame.maxY, draftFrame.minY + 1, "Last reply still visible while composing")
            print("Step", i, "expected", step.1, "accessibility", actual ?? "<unreported>")
            if i == 0 { try record("stop") }
            XCTAssertTrue(keyboard.exists, "Software keyboard closed at " + String(i))
        }
        phone.exact("Send")
        phone.text("한글")
        phone.capture("06-delivered")
        let done=app.buttons["Done"].firstMatch
        if done.exists && done.isHittable { done.tap() }
        if keyboard.waitForNonExistence(timeout: 6) {
            phone.text("한글")
            phone.capture("delivery-keyboard-down")
        }
    }
}
