import XCTest

final class PhoneFlow: XCTestCase {
    @MainActor
    func testTabGestures() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        func settle(_ seconds:Double = 0.4) {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: seconds))
        }
        var missed = [String]()
        let labels = ["Home","DMs","Activity","Files","Data"]
        func mark(_ key:String, _ current:String, _ state:String) {
            let entries = labels.map { name -> [String:Any] in
                let item = app.tabBars.buttons[name].firstMatch
                guard let attributes = try? item.snapshot() else { return ["label":name,"exists":false] }
                let frame = attributes.frame
                return ["label":attributes.label,"exists":true,"value":String(describing:attributes.value ?? ""),
                        "selected":attributes.isSelected,"hit":item.isHittable,"frame":[frame.minX,frame.minY,frame.width,frame.height]]
            }
            let log:[String:Any]=["key":key,"run":state,"current":current,"time":Date().timeIntervalSince1970,"items":entries]
            print("TAB_READOUT:", String(data:infoData(log),encoding:.utf8)!)
            let snap=XCTAttachment(screenshot:XCUIScreen.main.screenshot())
            snap.name=key
            snap.lifetime = .keepAlways
            add(snap)
        }
        func infoData(_ log:[String:Any])->Data {
            try! JSONSerialization.data(withJSONObject:log,options:.sortedKeys)
        }
        func show(_ state:String){
            app.launchArguments = ["-AppleLanguages","(en)","-AppleLocale","en_US"]
            app.launchEnvironment = ["TOUCH_CASE":state]
            app.launch()
            XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout:15))
            settle(1)
        }
        for state in ["counts","busy","dark","hide","hideDark"] {
            show(state)
            mark(state+"-start","Home",state)
            for (idx,name) in ["DMs","Activity","Files","Data","Home"].enumerated() {
                let tab=app.tabBars.buttons[name].firstMatch
                guard tab.waitForExistence(timeout:6),tab.isHittable else {
                    print(app.tabBars.debugDescription)
                    XCTFail("Cannot tap "+name)
                    return
                }
                let center=tab.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:0.5))
                center.tap()
                if !tab.wait(for:\.isSelected,toEqual:true,timeout:6) {
                    missed.append(state+"/"+name)
                }
                settle()
                guard app.state == .runningForeground else {
                    XCTFail("The study left the foreground on " + name)
                    return
                }
                mark(state+"-"+String(idx),name,state)
                if state=="busy" && name=="Activity" {
                    let table=app.tables.firstMatch
                    if table.waitForExistence(timeout:4) {
                        table.swipeUp()
                        settle(1.2)
                        mark("busy-activity-scroll","Activity",state)
                        table.swipeDown()
                        settle()
                    } else {missed.append("busy-activity-scroll")}
                }
            }
            if state=="busy" {
                let table=app.tables.firstMatch
                if table.exists {
                    table.swipeUp()
                    settle()
                    mark("busy-scrolled","Home",state)
                    table.swipeDown()
                }
                let tab=app.tabBars.buttons["Home"].firstMatch
                print("TAB_HOLD:",Date().timeIntervalSince1970)
                tab.press(forDuration:2.4)
                mark("busy-after-hold","Home",state)
                for j in 0..<4 {
                    for label in ["Files","Data"] {
                        let target=app.tabBars.buttons[label].firstMatch
                        if j%2==0 {target.tap()}
                        else { target.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:0.5)).tap() }
                        let ok=target.wait(for:\.isSelected,toEqual:true,timeout:6)
                        print("TAB_AGAIN",j,label,ok)
                        if !ok {
                            mark("busy-repeat-"+String(j)+"-"+label,label,state)
                            missed.append("repeat/"+String(j)+"/"+label)
                        }
                    }
                }
            }
            app.terminate()
        }
        let device = XCUIDevice.shared
        let previousOrientation = device.orientation
        defer {
            if previousOrientation == .portrait || previousOrientation == .landscapeLeft || previousOrientation == .landscapeRight {
                device.orientation = previousOrientation
            }
        }
        func appearance(_ name: String) throws {
            let endpoint = try XCTUnwrap(ProcessInfo.processInfo.environment["MOBILE_THEME"])
            guard endpoint.hasPrefix("http://127.0.0.1:") else { throw URLError(.badURL) }
            let url = try XCTUnwrap(URL(string: endpoint + "/" + name))
            let complete = expectation(description: "Simulator appearance " + name)
            URLSession.shared.dataTask(with: url) { _, response, error in
                XCTAssertNil(error)
                XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
                complete.fulfill()
            }.resume()
            wait(for: [complete], timeout: 50)
            settle(1.3)
        }
        try appearance("light")
        device.orientation = .portrait
        show("system")
        let direct = app.tabBars.buttons["DMs"].firstMatch
        func checkDirect(_ key: String) {
            settle(0.9)
            if !direct.wait(for:\.isSelected,toEqual:true,timeout:6) { missed.append(key) }
            mark(key,"DMs","system")
        }
        direct.tap()
        checkDirect("system-select")
        direct.tap()
        checkDirect("system-reselect")
        device.orientation = .landscapeLeft
        checkDirect("system-landscape")
        for (i,label) in ["Activity","Files","Data","Home","DMs"].enumerated() {
            let key="cycle-"+String(i)+"-landscape"
            let tab=app.tabBars.buttons[label].firstMatch
            guard tab.exists && tab.isHittable else {
                missed.append(key+"-"+label)
                continue
            }
            tab.tap()
            if !tab.wait(for:\.isSelected,toEqual:true,timeout:6) {missed.append(key+"-selection")}
            settle(0.8)
            mark(key,label,"system")
        }
        try appearance("dark")
        checkDirect("system-dark-landscape")
        device.orientation = .portrait
        checkDirect("system-dark-portrait")
        // Repeat in the other direction with a same-tab tap first. A stable
        // system bar keeps the same frames when that tap is delivered.
        device.orientation = .landscapeRight
        checkDirect("system-dark-right-landscape")
        direct.tap()
        checkDirect("system-dark-right-retap-landscape")
        device.orientation = .portrait
        checkDirect("system-dark-right-return")
        try appearance("light")
        checkDirect("system-light-portrait")
        let source = direct.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let finish = app.tabBars.buttons["Files"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        print("TAB_DRAG",Date().timeIntervalSince1970)
        source.press(forDuration: 0.35, thenDragTo: finish, withVelocity: .slow, thenHoldForDuration: 0.3)
        settle(1.2)
        let selected = labels.first(where: { app.tabBars.buttons[$0].firstMatch.isSelected }) ?? "Missing"
        print("TAB_DRAG_SELECTION",selected)
        mark("system-drag",selected,"system")
        device.orientation = .landscapeLeft
        settle(1.8)
        // Measure the effective hit area, including points outside the AX
        // rectangle. Only points within the reported bounds are required.
        let probes:[(String, String, CGFloat)] = [
            ("top","DMs",1), ("bottom","Files",1),
            ("above","DMs",-3), ("below","Activity",-3),
        ]
        for (whereHit,label,inset) in probes {
            let tab=app.tabBars.buttons[label].firstMatch
            guard tab.exists, tab.isHittable else {
                missed.append(whereHit+"/"+label)
                continue
            }
            if tab.isSelected {app.tabBars.buttons["Home"].firstMatch.tap();settle()}
            let rect=tab.frame
            let y=(whereHit=="top" || whereHit=="above") ? inset : rect.height-inset
            let spot=tab.coordinate(withNormalizedOffset:CGVector(dx:0.5,dy:0))
                .withOffset(CGVector(dx:0,dy:y))
            let before=Date().timeIntervalSince1970
            spot.tap()
            settle(1.2)
            let actual=labels.first(where:{app.tabBars.buttons[$0].firstMatch.isSelected}) ?? "Missing"
            print("TAB_EDGE",whereHit,label,actual,rect.minY+y,rect,before)
            mark("edge-"+whereHit+"-landscape",actual,"system")
            if inset>0 && actual != label {missed.append(whereHit+"/"+label)}
        }
        device.orientation = .portrait
        settle(1)
        app.terminate()
        let prefs=XCUIApplication(bundleIdentifier:"com.apple.Preferences")
        prefs.launchArguments = ["-AppleLanguages","(en)","-AppleLocale","en_US"]
        prefs.launch()
        settle(1.3)
        func scrollSettings(_ upward:Bool=true) {
            let begin = prefs.coordinate(withNormalizedOffset:CGVector(dx:0.47,dy:upward ? 0.69:0.35))
            let end = prefs.coordinate(withNormalizedOffset:CGVector(dx:0.47,dy:upward ? 0.35:0.69))
            begin.press(forDuration:0.09,thenDragTo:end,withVelocity:.slow,thenHoldForDuration:0.45)
            settle(1.1)
        }
        func preferencesFrame(_ key:String){
            let snap=XCTAttachment(screenshot:XCUIScreen.main.screenshot())
            snap.name="settings-"+key
            snap.lifetime = .keepAlways
            add(snap)
        }
        func pressRow(_ choices:[String]) -> Bool {
            let expected = choices.first!
            let next = prefs.navigationBars.matching(NSPredicate(format:"identifier == %@ OR label == %@",expected,expected)).firstMatch
            let match=NSPredicate(format:"label IN %@ OR identifier IN %@",choices,choices)
            for i in 0..<9 {
                var found:XCUIElement?
                for query in [prefs.cells,prefs.buttons,prefs.staticTexts] {
                    let element=query.matching(match).firstMatch
                    if element.exists && element.isHittable {
                        found=element
                        break
                    }
                }
                guard let row=found else {
                    scrollSettings()
                    continue
                }
                settle(0.75)
                guard row.exists else { continue }
                let bounds = prefs.frame, y=row.frame.midY
                guard y < bounds.maxY-102 && y > bounds.minY+115 else {
                    scrollSettings(y >= bounds.midY)
                    continue
                }
                let multiline = row.frame.height>90
                let x = multiline ? row.frame.minX + 83 : bounds.midX
                let targetY = multiline ? row.frame.minY + 34 : y
                let pt=prefs.coordinate(withNormalizedOffset:CGVector(dx:0,dy:0))
                    .withOffset(CGVector(dx:x-bounds.minX,dy:targetY-bounds.minY))
                print("SETTINGS_TAP",expected, row.frame)
                preferencesFrame(expected+"-"+String(i))
                if (i % 3) == 1 {
                    row.tap()
                } else if (i % 3) == 2, multiline {
                    prefs.coordinate(withNormalizedOffset:CGVector(dx:0.88,dy:0))
                        .withOffset(CGVector(dx:0,dy:y-bounds.minY)).tap()
                } else {
                    pt.tap()
                }
                if next.waitForExistence(timeout:4) {
                    settle(0.7)
                    return true
                }
                if !prefs.navigationBars["Settings"].exists && expected=="Accessibility"
                    && prefs.staticTexts.matching(NSPredicate(format:"label CONTAINS[c] %@", "Display & Text Size")).firstMatch.exists { return true }
                if expected=="Display & Text Size" && prefs.staticTexts.matching(
                    NSPredicate(format:"label CONTAINS[c] %@", "Bold Text")).firstMatch.exists { return true }
                preferencesFrame("after-"+expected+"-"+String(i))
                if i>6 { break }
            }
            return false
        }
        guard pressRow(["Accessibility","ACCESSIBILITY","ACCESSIBILITY_SETTINGS"]),
              pressRow(["Display & Text Size","Display and Text Size","DISPLAY_AND_TEXT","DISPLAY_AND_TEXT_SIZE"]) else {
            print(prefs.debugDescription.suffix(14500))
            XCTFail("Accessibility settings unavailable")
            return
        }
        let match = NSPredicate(format:"label CONTAINS[c] %@ OR identifier CONTAINS[c] %@", "Reduce Transparency","REDUCE_TRANSPARENCY")
        let toggle=prefs.switches.matching(match).firstMatch
        for _ in 0..<4 {
            if toggle.exists && toggle.isHittable { break }
            let row=prefs.cells.matching(match).firstMatch
            if row.exists && row.isHittable && row.switches.firstMatch.exists { break }
            scrollSettings()
        }
        let theSwitch = toggle.exists ? toggle : prefs.cells.matching(match).firstMatch.switches.firstMatch
        guard theSwitch.exists && theSwitch.isHittable else {
            print(prefs.debugDescription.suffix(14000))
            XCTFail("Reduce Transparency missing")
            return
        }
        func setTransparency(_ value: String) {
            for step in 0..<4 {
                guard theSwitch.exists, (theSwitch.value as? String) != value else {return}
                let area = theSwitch.frame, bounds = prefs.frame
                if area.midY > bounds.maxY-74 || area.midY < bounds.minY+101 {
                    scrollSettings(area.midY >= bounds.midY)
                    continue
                }
                print("SETTINGS_TARGET",area,bounds)
                // In a Settings cell the accessible switch can span the
                // entire title. Touch the visible accessory on the right.
                let point = prefs.coordinate(withNormalizedOffset:CGVector(dx:1,dy:0))
                    .withOffset(CGVector(dx: -66,dy:area.midY-bounds.minY))
                if step == 2 { theSwitch.tap() }
                else { point.tap() }
                settle(1.35)
            }
        }
        let changed = (theSwitch.value as? String) != "1"
        if changed { setTransparency("1") }
        preferencesFrame("transparency")
        print("SETTINGS_SWITCH",String(describing:theSwitch.value))
        XCTAssertEqual(theSwitch.value as? String, "1")
        // The outer harness creates a separate virtual device for this
        // test and deletes it on exit, including all temporary settings.
        prefs.terminate()
        for state in ["F1","F2","F3","F4","F5"] {
            show(state)
            mark(state,state == "F1" ? "Files" : "Home",state)
            app.terminate()
        }
        XCTAssertTrue(missed.isEmpty, "Unselected taps: "+String(describing:missed))
    }
}
