import XCTest

final class PhoneFlow: XCTestCase {
    @MainActor
    func testTabGestures() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        func settle(_ seconds:Double = 0.4) {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: seconds))
        }
        let labels = ["Home","DMs","Activity","Files","Data"]
        func mark(_ key:String, _ current:String, _ state:String) {
            let entries = labels.map { name -> [String:Any] in
                let item = app.tabBars.buttons[name].firstMatch
                if !item.exists { return ["label":name,"exists":false] }
                let frame = item.frame
                return ["label":item.label,"exists":true,"value":String(describing:item.value ?? ""),
                        "selected":item.isSelected,"hit":item.isHittable,"frame":[frame.minX,frame.minY,frame.width,frame.height]]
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
        for state in ["counts","busy","dark"] {
            show(state)
            mark(state+"-start","Home",state)
            for (idx,name) in ["DMs","Activity","Files","Data","Home"].enumerated() {
                let tab=app.tabBars.buttons[name].firstMatch
                guard tab.waitForExistence(timeout:6),tab.isHittable else {
                    print(app.tabBars.debugDescription)
                    XCTFail("Cannot tap "+name)
                    return
                }
                tab.tap()
                settle()
                guard app.state == .runningForeground else {
                    XCTFail("The study left the foreground on " + name)
                    return
                }
                mark(state+"-"+String(idx),name,state)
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
            }
            app.terminate()
        }
        let prefs=XCUIApplication(bundleIdentifier:"com.apple.Preferences")
        prefs.launchArguments = ["-AppleLanguages","(en)","-AppleLocale","en_US"]
        prefs.launch()
        settle(1.3)
        func pressRow(_ choices:[String]) -> Bool {
            for _ in 0..<6 {
                let match=NSPredicate(format:"label IN %@ OR identifier IN %@",choices,choices)
                for query in [prefs.cells,prefs.staticTexts,prefs.buttons] {
                    let element=query.matching(match).firstMatch
                    if element.exists && element.isHittable {
                        element.tap()
                        settle(0.92)
                        return true
                    }
                }
                prefs.swipeUp()
                settle()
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
            prefs.swipeUp()
            settle()
        }
        let theSwitch = toggle.exists ? toggle : prefs.cells.matching(match).firstMatch.switches.firstMatch
        guard theSwitch.exists && theSwitch.isHittable else {
            print(prefs.debugDescription.suffix(14000))
            XCTFail("Reduce Transparency missing")
            return
        }
        let changed = (theSwitch.value as? String) != "1"
        if changed { theSwitch.tap();settle(1.2) }
        defer {
            if changed {
                prefs.activate()
                settle()
                if theSwitch.exists && theSwitch.isHittable && theSwitch.value as? String == "1" {
                    theSwitch.tap()
                }
            }
            prefs.terminate()
        }
        for state in ["F1","F2","F3"] {
            show(state)
            mark(state,"Files",state)
            app.terminate()
        }
    }
}
