import XCTest

final class PhoneFlow: XCTestCase {
    @MainActor
    func testWorkspaceMenu() throws {
        continueAfterFailure = false
        let app=XCUIApplication()
        let device=XCUIDevice.shared
        func settle(_ seconds:Double = 0.6) {
            RunLoop.current.run(until:Date(timeIntervalSinceNow:seconds))
        }
        func configure(_ setting:String) throws {
            let server = try XCTUnwrap(ProcessInfo.processInfo.environment["MENU_SIMULATOR"])
            guard server.hasPrefix("http://127.0.0.1:") else {throw URLError(.badURL)}
            let url = try XCTUnwrap(URL(string:server+"/"+setting))
            let finished=expectation(description:setting)
            URLSession.shared.dataTask(with: URLRequest(url:url, timeoutInterval:125)){ _, res, error in
                XCTAssertNil(error)
                XCTAssertEqual((res as? HTTPURLResponse)?.statusCode,200)
                finished.fulfill()
            }.resume()
            wait(for:[finished],timeout:138)
            settle(0.8)
        }
        defer {device.orientation = .portrait}
        var names=["Profile","Settings","About Work System","Sign out"]
        func item(_ name:String)->XCUIElement {
            let byLabel=NSPredicate(format:"label BEGINSWITH[c] %@",name)
            return app.buttons.matching(byLabel).firstMatch
        }
        func visibleCenter(_ rect:CGRect, in viewport:CGRect)->Bool {
            guard !rect.isNull, !rect.isInfinite, !rect.isEmpty else {return false}
            return viewport.contains(CGPoint(x:rect.midX,y:rect.midY))
        }
        func scrollMenu(from x:CGFloat) {
            let wide = app.frame.width > app.frame.height
            let start = app.coordinate(withNormalizedOffset: CGVector(dx:x,dy:wide ? 0.74:0.49))
            let stop = app.coordinate(withNormalizedOffset: CGVector(dx:x,dy:wide ? 0.43:0.23))
            start.press(forDuration:0.075,thenDragTo:stop,withVelocity:.slow,thenHoldForDuration:0.35)
            settle()
        }
        func shot(_ tag:String){
            let snap=XCTAttachment(screenshot:XCUIScreen.main.screenshot())
            snap.name=tag
            snap.lifetime = .keepAlways
            add(snap)
        }
        func record(_ tag:String) -> Set<String> {
            shot(tag)
            let viewport=app.frame
            var reachable=Set<String>()
            let result=names.map { name -> [String:Any] in
                let entry=item(name)
                guard entry.exists,let snap=try? entry.snapshot() else {return ["name":name,"exists":false]}
                let f=snap.frame
                // XCTest raises a failure for isHittable on a recycled offscreen row.
                let hit=visibleCenter(f,in:viewport) && entry.isHittable
                if hit {reachable.insert(name)}
                guard f.minX.isFinite && f.minY.isFinite else {return ["name":name,"exists":true,"hit":false]}
                return ["name":name,"exists":true,"label":snap.label,"value":String(describing:snap.value ?? ""),"hit":hit,
                        "frame":[f.minX,f.minY,f.width,f.height]]
            }
            let data:[String:Any]=["id":tag,"rows":result,"width":app.frame.width,"height":app.frame.height]
            print("MENU_RESULT:", String(data:try! JSONSerialization.data(withJSONObject:data,options:.sortedKeys),encoding:.utf8)!)
            return reachable
        }
        let settings = [
           ("standard","large"),
           ("larger","extra-extra-extra-large"),
           ("access","accessibility-large"),
           ("maximum","accessibility-extra-extra-extra-large"),
        ]
        var absent=[String]()
        let retakes = Set(["access-long-light","access-name-dark","access-name-dark-wide","access-name-light","access-name-light-wide","larger-long-light","larger-name-dark","larger-name-light","maximum-both-light","maximum-long-dark","maximum-long-dark-wide","maximum-long-light","maximum-long-light-wide","maximum-name-dark","maximum-name-dark-wide","maximum-name-light","maximum-name-light-wide","standard-long-light","standard-name-dark","standard-name-light"])
        for (id,size) in settings {
            if !retakes.contains(where: { $0.hasPrefix(id+"-") }) {continue}
            try configure(size)
            for dark in [false,true] {
                if !retakes.contains(where: { $0.hasPrefix(id+"-") && $0.contains(dark ? "-dark" : "-light") }) {continue}
                try configure(dark ? "dark":"light")
                settle(2.6)
                for wide in (id=="access" || id=="maximum" ? [false,true] : [false]) {
                    var options: [(String,[String])] = [("name", [])]
                    if (!dark && !wide) || id == "maximum" {
                        options.append(("long", ["-WorkspaceLong"]))
                    }
                    if id == "maximum" && !wide && !dark {
                        options.append(("both", ["-WorkspaceTitle","both"]))
                    }
                    for (variant,extra) in options {
                        names[0] = "Profile"
                        let name=id+"-"+variant+(dark ? "-dark":"-light")+(wide ? "-wide":"")
                        if !retakes.contains(name) {continue}
                        device.orientation=wide ? .landscapeLeft : .portrait
                        app.launchArguments = ["-AppleLanguages","(en)","-AppleLocale","en_US"] + extra
                        app.launchEnvironment=["MENU_CASE":name]
                        app.launch()
                        settle(1.8)
                        if (app.frame.width > app.frame.height) != wide {
                            device.orientation = wide ? .landscapeLeft : .portrait
                            settle(1.4)
                        }
                        if (app.frame.width > app.frame.height) != wide {absent.append(name+"-rotation")}
                        let workspace=app.navigationBars.buttons.matching(NSPredicate(format:"label CONTAINS[c] %@", "Northwind")).firstMatch
                        guard workspace.waitForExistence(timeout:12) && workspace.isHittable else {
                            shot(name+"-missing")
                            print("MENU_FAILED",name,app.debugDescription.prefix(5000))
                            absent.append(name)
                            app.terminate()
                            continue
                        }
                        shot(name+"-closed")
                        workspace.tap()
                        settle(0.85)
                        var hits = record(name+"-open")
                        var reached = hits
                        let startRow=item(names[0])
                        let scrollX = startRow.exists ? startRow.frame.midX/app.frame.width : (wide ? 0.25:0.5)
                        for index in 1...7 {
                            if hits.contains("Sign out") && reached.count==names.count {break}
                            scrollMenu(from:scrollX)
                            hits=record(name+"-scroll"+String(index))
                            reached.formUnion(hits)
                        }
                        if hits.contains("Sign out") {
                            // All actions in this stand-alone designer study are inert.
                            item("Sign out").tap()
                            settle()
                            shot(name+"-done")
                            if item("Sign out").exists {absent.append(name+"-dismiss")}
                        } else {
                            print("MENU_FAILED",name,app.debugDescription.prefix(7200))
                            absent.append(name)
                        }
                        app.terminate()
                    }
                }
            }
        }
        print("MENU_INCOMPLETE",absent)
        XCTAssertTrue(absent.isEmpty, String(describing:absent))
    }
}
