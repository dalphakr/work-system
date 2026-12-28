        if keyboard.exists {
            let done=app.buttons["Done"].firstMatch
            if done.exists && done.isHittable { done.tap() }
            if keyboard.waitForNonExistence(timeout: 5) {
                phone.text("한글")
                phone.capture("delivery-keyboard-down")
            }
        }
        // Continue from a real keyboard delivery, then start a new WebKit
        // page with the same selected keyboard and the same GitHub fixture.
        app.terminate()
        try phone.launch()
        phone.assets()
        phone.tap("안내서.pdf")
        phone.wait(phone.button("Go to page"), "Guide document")
        phone.waitUntilLoaded()
        phone.exact("Find in PDF")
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
            let end=Date(timeIntervalSinceNow:5)
            while Date() < end && (search.value as? String) != step.1 { settle() }
            settle()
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
        phone.text("1 of 3")
        for (current,name) in [("2 of 3","108-pdf-korean-next"),("3 of 3","109-pdf-korean-last")] {
            phone.exact("Next result")
            phone.text(current)
            settle()
            phone.capture(name)
        }
        phone.exact("Close find")
        phone.wait(phone.button("Go to page"),"Still reading the same guide")
        phone.capture("guide-find-done")
    }

    @MainActor
    func testPhotoChange() throws {
        let p = Phone(self)
        try p.launch()
        p.native("mobile.workspace")
        p.native("Settings")
        p.tap("Edit profile,")
        p.exact("Add photo")
        p.menu("Choose from library")
        let loading=p.app.navigationBars["PUPickerUnavailableView"].firstMatch
        if loading.waitForExistence(timeout:6) {
            _ = loading.waitForNonExistence(timeout:65)
        }
        _ = p.app.buttons["Sort and Filter"].firstMatch.waitForExistence(timeout:20)
        RunLoop.current.run(until:Date(timeIntervalSinceNow:2.5))
        p.capture("photo-grid")
        print("PHOTO_GRID", p.app.debugDescription.suffix(4000))
        // The system photo picker may not vend its thumbnails as cells.
        // Locate only the pure red fixture imported to this blank simulator.
        let display = XCUIScreen.main.screenshot().image
        let cg = try XCTUnwrap(display.cgImage)
        let space = CGColorSpaceCreateDeviceRGB()
        let pixel = try XCTUnwrap(CGContext(data:nil,width:1,height:1,bitsPerComponent:8,
            bytesPerRow:4,space:space,bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue))
        let rgba = try XCTUnwrap(pixel.data).assumingMemoryBound(to:UInt8.self)
        var hit:CGVector?
        for row in 20...64 {
            let y = CGFloat(row)/100
            let x:CGFloat = 1.0/6
            let position = CGRect(x:floor(CGFloat(cg.width)*x),y:floor(CGFloat(cg.height)*y),width:1,height:1)
            guard let one=cg.cropping(to:position) else { continue }
            pixel.draw(one,in:CGRect(x:0,y:0,width:1,height:1))
            if rgba[0]>230 && rgba[1]<30 && rgba[2]<30 && rgba[3]>240 {
                hit = CGVector(dx:x,dy:y+0.036)
                break
            }
        }
        let destination = try XCTUnwrap(hit,"Red fixture not visible")
        p.app.coordinate(withNormalizedOffset:destination).tap()
        RunLoop.current.run(until:Date(timeIntervalSinceNow:1.25))
        p.capture("photo-choice")
        for name in ["Choose","Done","Add","Use Photo"] {
            if p.web.buttons["Change photo"].firstMatch.exists { break }
            let confirm=p.app.buttons[name].firstMatch
            if confirm.exists && confirm.isHittable { confirm.tap(); break }
        }
        let change = p.wait(p.web.buttons["Change photo"].firstMatch, "Uploaded image")
        RunLoop.current.run(until:Date(timeIntervalSinceNow:1.3))
        p.capture("112-photo")
        let picture=try XCTUnwrap(XCUIScreen.main.screenshot().image.cgImage)
        var foundRed=false
        for y in stride(from:117, through:340, by:6) {
            let ratio = CGFloat(picture.width)/p.app.frame.width
            let rect = CGRect(x:floor(change.frame.midX*ratio),y:floor(CGFloat(y)*ratio),width:1,height:1)
            guard let sample=picture.cropping(to:rect) else {continue}
            pixel.draw(sample,in:CGRect(x:0,y:0,width:1,height:1))
            if rgba[0]>215 && rgba[1]<54 && rgba[2]<54 {foundRed=true;break}
        }
        XCTAssertTrue(foundRed, "The selected photo should replace the initials")
        change.tap()
        p.menu("Remove photo")
        XCTAssertTrue(change.waitForNonExistence(timeout:14))
        p.wait(p.web.buttons["Add photo"].firstMatch, "Profile without a photo")
    }
