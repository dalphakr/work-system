final class PhoneFlow: XCTestCase {
    @MainActor
    func testReportAndPhoto() throws {
        let p = Phone(self)
        try p.launch()
        p.discussion()
        p.text("Kicking off the mobile pass").tap()
        p.wait(p.button("Verify the revised amounts"), "Delivered issue")
        let editor = p.composer()
        editor.tap()
        p.wait(p.app.keyboards.firstMatch, "Draft focus")
        editor.typeText("Check the marked image")
        p.exact("Attach")
        p.menu("Photo library")
        let loading=p.app.navigationBars["PUPickerUnavailableView"].firstMatch
        if loading.waitForExistence(timeout:6) {
            _ = loading.waitForNonExistence(timeout:65)
        }
        _ = p.app.buttons["Sort and Filter"].firstMatch.waitForExistence(timeout:20)
        RunLoop.current.run(until:Date(timeIntervalSinceNow:2.5))
        p.capture("photo-grid")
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
        for name in ["Add","Done","Choose","Use Photo"] {
            if p.button("Remove ").exists { break }
            let confirm=p.app.buttons[name].firstMatch
            if confirm.exists && confirm.isHittable { confirm.tap(); break }
        }
        p.wait(p.button("Remove "), "Attached photo")
        p.wait(p.web.staticTexts.matching(NSPredicate(format:"label CONTAINS %@", "Uploaded")).firstMatch, "Photo ready")
        p.waitForDraft("Check the marked image")
        p.capture("ready-photo")
        p.exact("Send")
        p.text("Check the marked image")
        // Sending returns focus to Reply. Wait for the posted image,
        // not for the software keyboard to disappear.
        let editorAfterSend = p.composer()
        XCTAssertFalse((editorAfterSend.value as? String ?? "").contains("Check the marked image"))
        let sent = p.wait(p.button("Open photo.png"), "Photo in the delivered reply")
        XCTAssertTrue(sent.wait(for: \.isHittable, toEqual:true, timeout:10))
        RunLoop.current.run(until:Date(timeIntervalSinceNow:0.9))
        p.capture("received-photo")
        print("Attached image hit target",sent.frame)
        XCTAssertGreaterThanOrEqual(sent.frame.width,44)
        XCTAssertGreaterThanOrEqual(sent.frame.height,44)
        sent.coordinate(withNormalizedOffset: CGVector(dx:0.22,dy:0.26)).tap()
        p.wait(p.button("Zoom in"),"Image reader")
        p.capture("open-photo")
        p.back()
        p.wait(p.button("Open photo.png"), "Same reply after Back")
    }
}
