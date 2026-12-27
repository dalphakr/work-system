        // Continue from a real keyboard delivery, then start a new WebKit
        // page with the same selected keyboard and the same GitHub fixture.
        app.terminate()
        try phone.launch()
        phone.assets()
        phone.tap("안내서.pdf")
        phone.wait(phone.button("Next page"), "Guide document")
        phone.waitUntilLoaded()
        phone.exact("Find")
        let search = phone.wait(phone.web.searchFields.firstMatch, "Find in PDF")
        search.tap()
        phone.wait(keyboard, "Find keyboard")
        settle()
        phone.capture("guide-find-open")
        for index in 0..<3 {
            if key(["ㅎ", "히읗"]).exists { break }
            let globe=app.descendants(matching:.any).matching(NSPredicate(
                format:"label CONTAINS[c] %@ OR identifier == %@ OR label == %@", "next keyboard", "Next keyboard", "Switch Keyboard"
            )).firstMatch
            guard globe.exists else { break }
            globe.tap()
            settle()
            phone.capture("guide-find-keyboard-"+String(index))
        }
        for (i, step) in keys.prefix(5).enumerated() {
            let active = phone.wait(key(step.0),"Korean Find key " + step.0.first!)
            active.tap()
            phone.capture(i == 2 ? "106-pdf-korean-ime" : "guide-search-"+String(i))
            let value = search.value as? String
            print("GUIDE_FIND",i,step.1,value ?? "<unknown>")
            XCTAssertTrue(keyboard.exists)
            XCTAssertEqual(value,step.1)
        }
        let space=key(["space", "Space", "간격", "스페이스", "공백", "띄어쓰기"])
        if space.exists { space.tap() }
        else {
            print("GUIDE_KEYS",keyboard.debugDescription.suffix(6200))
            search.typeText(" ")
        }
        settle()
        phone.capture("107-pdf-korean-result")
        XCTAssertEqual((search.value as? String)?.trimmingCharacters(in:.whitespaces), "한")
        phone.text("1/3")
        for (current,name) in [("2/3","108-pdf-korean-next"),("3/3","109-pdf-korean-last")] {
            phone.exact("Next result")
            phone.text(current)
            settle()
            phone.capture(name)
        }
        phone.exact("Close find")
        phone.wait(phone.button("Next page"),"Still reading the same guide")
        phone.capture("guide-find-done")
    }

    @MainActor
    func testPhotoChange() throws {
        let p = Phone(self)
        try p.launch()
        p.native("mobile.workspace")
        p.native("Settings")
        let picker = p.wait(p.web.buttons["Upload photo"].firstMatch, "Upload photo")
        let center = picker.frame
        p.app.coordinate(withNormalizedOffset:CGVector(dx:0,dy:0)).withOffset(
            CGVector(dx:center.midX,dy:center.midY)
        ).tap()
        p.wait(p.app.buttons["Photo Library"].firstMatch, "Photo Library selection").tap()
        let loading=p.app.navigationBars["PUPickerUnavailableView"].firstMatch
        if loading.waitForExistence(timeout:6) {
            _ = loading.waitForNonExistence(timeout:65)
        }
        _ = p.app.collectionViews.cells.firstMatch.waitForExistence(timeout:28)
        RunLoop.current.run(until:Date(timeIntervalSinceNow:2.5))
        p.capture("photo-grid")
        print("PHOTO_GRID", p.app.debugDescription.suffix(4000))
        let item=p.app.collectionViews.cells.matching(NSPredicate(
            format:"label CONTAINS[c] 'photo' OR label CONTAINS[c] 'today' OR label CONTAINS[c] 'image'"
        )).firstMatch
        if item.exists { item.tap() }
        else {
            let first=p.app.collectionViews.cells.allElementsBoundByIndex.first {
                $0.frame.width>42 && $0.frame.width<225 && $0.frame.height>42 && $0.isHittable
            }
            let firstCell = try XCTUnwrap(first)
            firstCell.tap()
        }
        RunLoop.current.run(until:Date(timeIntervalSinceNow:1.25))
        p.capture("photo-choice")
        for name in ["Choose","Done","Add","Use Photo"] {
            if p.web.buttons["Remove"].firstMatch.exists { break }
            let confirm=p.app.buttons[name].firstMatch
            if confirm.exists && confirm.isHittable { confirm.tap(); break }
        }
        p.wait(p.web.buttons["Remove"].firstMatch, "Remove uploaded image")
        RunLoop.current.run(until:Date(timeIntervalSinceNow:1.3))
        p.capture("112-photo")
        p.exact("Remove")
        XCTAssertTrue(p.web.buttons["Remove"].firstMatch.waitForNonExistence(timeout:14))
    }
