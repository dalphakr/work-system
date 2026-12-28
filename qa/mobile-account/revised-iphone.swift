final class PhoneFlow: XCTestCase {
    @MainActor
    func testResetInviteAndFirstMessage() throws {
        let p=Phone(self)
        let env=ProcessInfo.processInfo.environment
        func sample(_ field:String) throws -> String {
            try XCTUnwrap(env["MOBILE_LINK_"+field])
        }
        func pause(_ n:Double = 0.5) {
            RunLoop.current.run(until:Date(timeIntervalSinceNow:n))
        }
        p.app.launchArguments=["-AppleLanguages","(en)","-AppleLocale","en_US"]
        p.app.launch()
        p.wait(p.web,"Workspace app")
        let keyboard=p.app.keyboards.firstMatch
        func type(_ element:XCUIElement,_ text:String) {
            let input=p.wait(element,"Input field")
            input.coordinate(withNormalizedOffset:CGVector(dx:0.35,dy:0.5)).tap()
            if !keyboard.waitForExistence(timeout:10) {input.tap()}
            p.wait(keyboard,"Keyboard")
            pause()
            input.typeText(text)
            pause()
        }
        func open(_ kind:String) throws {
            let link=try sample(kind)
            guard link.hasPrefix("http://127.0.0.1:") else { throw URLError(.badURL) }
            p.wait(p.web.buttons["Continue"],"Address form")
            let address=p.web.textFields.firstMatch
            let original=address.value as? String ?? ""
            if original.hasPrefix("http://127.0.0.1:") {
                // Replace the full saved address. A WebKit field can select the
                // previous URL on first focus, so an appended path is ambiguous.
                guard link.hasPrefix(original) else { throw URLError(.badURL) }
                address.coordinate(withNormalizedOffset:CGVector(dx:0.95,dy:0.5)).tap()
                p.wait(keyboard,"Local address keyboard")
                pause()
                address.coordinate(withNormalizedOffset:CGVector(dx:0.98,dy:0.5)).tap()
                address.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: original.count))
                let cleared = Date(timeIntervalSinceNow: 8)
                while let value = address.value as? String,
                      !value.isEmpty && value != "team.example.com" && Date() < cleared {
                    pause(0.2)
                }
                let remaining = address.value as? String ?? ""
                guard remaining.isEmpty || remaining == "team.example.com" else {
                    XCTFail("The saved server address did not clear")
                    throw URLError(.badURL)
                }
                address.typeText(link)
            } else { type(address,link) }
            let entered = Date(timeIntervalSinceNow: 10)
            while (address.value as? String) != link && Date() < entered { pause(0.2) }
            if address.value as? String != link {
                XCTFail("The workspace link was not replaced")
                throw URLError(.badURL)
            }
            let trust=p.web.switches.matching(
                NSPredicate(format:"label BEGINSWITH %@", "I trust this network")
            ).firstMatch
            p.wait(trust,"Test network confirmation")
            let confirmed=p.web.switches.matching(NSPredicate(
                format:"label BEGINSWITH %@ AND value == %@", "I trust this network", "1"
            )).firstMatch
            if !confirmed.exists {
                trust.coordinate(withNormalizedOffset: CGVector(dx: 0.025,dy: 0.5)).tap()
                if !confirmed.waitForExistence(timeout: 3) {
                    // The web view may have moved when the URL keyboard exited.
                    trust.coordinate(withNormalizedOffset: CGVector(dx: 0.025,dy: 0.5)).tap()
                }
            }
            p.wait(confirmed,"Local server consent checked")
            pause()
            p.exact("Continue")
            p.wait(p.web.buttons[kind=="RESET" ? "Update password":"Join Northwind"],"Account form")
            _=keyboard.waitForNonExistence(timeout:4)
        }
        try open("RESET")
        p.capture("141-reset")
        let secret=p.web.secureTextFields.firstMatch
        type(secret,try sample("PASS1"))
        p.exact("Update password")
        p.text("Password updated.")
        p.capture("142-reset-done")
        type(secret,"wrong")
        p.exact("Sign in")
        p.text("Check your email and password.")
        let hide = p.app.buttons["Done"].firstMatch
        if hide.exists && hide.isHittable { hide.tap() }
        _ = keyboard.waitForNonExistence(timeout: 5)
        pause()
        p.capture("143-wrong-password")
        secret.coordinate(withNormalizedOffset:CGVector(dx:0.88,dy:0.5)).tap()
        p.wait(keyboard,"Correct the test password")
        pause()
        let erase = keyboard.descendants(matching:.any).matching(
            NSPredicate(format:"(label ==[c] %@ OR identifier ==[c] %@)","delete","delete")
        ).firstMatch
        p.wait(erase,"Delete key")
        for _ in 0..<5 {
            if (secret.value as? String ?? "").isEmpty {break}
            erase.tap()
        }
        pause()
        if !(secret.value as? String ?? "").isEmpty {
            p.capture("password-correction-diagnostic")
            // A cold launch must never retain failed credentials.
            p.app.terminate()
            p.app.launch()
            p.wait(p.web.buttons["Sign in"].firstMatch,"Known workspace")
            let email=p.wait(p.web.textFields["Email"].firstMatch,"User email")
            if (email.value as? String ?? "").isEmpty { type(email,try sample("EMAIL")) }
            XCTAssertEqual((secret.value as? String ?? "").count,0,"Forget the rejected credential")
            type(secret,try sample("PASS1"))
        } else {
            secret.typeText(try sample("PASS1"))
        }
        pause()
        p.exact("Sign in")
        let team = p.button("discussion")
        if !team.waitForExistence(timeout: 90) {
            p.capture("reset-load-stalled")
            throw NSError(domain:"Test workspace did not finish loading",code:1)
        }
        p.waitUntilLoaded()
        p.capture("144-team-home")
        p.native("mobile.workspace")
        p.native("Sign out")
        XCTAssertTrue(p.app.wait(for:.runningForeground,timeout:3))
        let prompt = p.wait(p.app.alerts["Sign out of Northwind?"], "iPhone sign-out prompt")
        p.capture("89-sign-out")
        p.wait(prompt.buttons["Sign out"], "Sign out of this workspace").tap()
        XCTAssertTrue(p.web.buttons["Continue"].firstMatch.waitForExistence(timeout: 38))
        try open("INVITE")
        p.capture("145-invite")
        type(p.web.textFields["Name"],try sample("NAME"))
        p.capture("146-invite-focus")
        // Close the native assistant before editing the password.
        let done=p.app.buttons["Done"].firstMatch
        if done.waitForExistence(timeout:3) && done.isHittable {
            done.tap()
        } else {
            // Tap the top-right confirmation tick of the system input assistant.
            let bottomOfWebInput=keyboard.frame.minY
            let tick=p.app.coordinate(withNormalizedOffset:.zero).withOffset(
                CGVector(dx:p.app.frame.width - 42,dy:bottomOfWebInput - 29)
            )
            tick.tap()
        }
        if !keyboard.waitForNonExistence(timeout:5) {
            p.capture("invitation-keyboard-diagnostic")
            p.web.staticTexts["Email"].firstMatch.tap()
        }
        XCTAssertTrue(keyboard.waitForNonExistence(timeout:5))
        pause()
        type(secret,try sample("PASS2"))
        p.exact("Join Northwind")
        p.wait(p.button("Add a workspace channel"), "Invited member Home")
        p.waitUntilLoaded()
        p.capture("147-new-member")
        p.exact("Browse channels")
        p.wait(p.web.searchFields.firstMatch, "Browse the first channel")
        p.tap("announcements")
        p.wait(p.button("Join channel"),"Not joined")
        p.capture("148-join")
        p.tap("Join channel")
        let input=p.composer()
        p.waitUntilLoaded()
        p.capture("149-channel-empty")
        let body=try sample("BODY")
        type(input,body)
        p.capture("150-channel-draft")
        p.exact("Send")
        p.text(body)
        p.waitUntilLoaded()
        p.capture("151-channel-first")
    }
}
