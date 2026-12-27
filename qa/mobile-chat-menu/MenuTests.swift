import XCTest

final class PhoneFlow: XCTestCase {
    @MainActor
    func testPhoneMenus() throws {
        continueAfterFailure = true
        let app=XCUIApplication()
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
        struct Regions:Decodable {
            let messages:[String:[Int]]
            let overlays:[String:[Int]]
            let card:[Int]
            let typing:Bool
        }
        struct Scene {
            let id:String
            let page:String
            var focus:String? = nil
            var target:String? = nil
            var keyboard:Bool = false
            var extra:[String] = []
        }
        func box(_ area:CGRect) -> [Int] {
            guard !area.isNull, !area.isInfinite, area.minY.isFinite, area.width<100000 else {return []}
            return [area.minX,area.minY,area.width,area.height].map {Int($0.rounded())}
        }
        func snap(_ tag:String, error:String=""){
            let shotTime=Date().timeIntervalSince1970
            let shot=XCTAttachment(screenshot:XCUIScreen.main.screenshot())
            shot.name=tag
            shot.lifetime = .keepAlways
            add(shot)
            var items=[[String:Any]]()
            func list(_ element: any XCUIElementSnapshot) {
                if element.elementType == .button || element.elementType == .menuItem || element.elementType == .textView || element.elementType == .alert || element.elementType == .keyboard {
                    items.append(["id":String(element.identifier.prefix(60)),"name":String(element.label.prefix(128)),
                                  "kind":element.elementType.rawValue,"frame":box(element.frame),
                                  "enabled":element.isEnabled,"selected":element.isSelected,"value":String(describing:element.value ?? "").prefix(100).description])
                }
                if element.elementType != .keyboard {
                    for child in element.children { list(child) }
                }
            }
            if let outline = try? app.snapshot() { list(outline) }
            var data:[String:Any]=["id":tag,"time":shotTime, "rows":items,"screen":box(app.frame),"error":error]
            let details=app.descendants(matching:.any)["study.regions"].firstMatch
            if details.exists,let value=details.value as? String, let parsed=try? JSONSerialization.jsonObject(with:Data(value.utf8)){
                data["page"]=parsed
            }
            let json=try! JSONSerialization.data(withJSONObject:data,options:.sortedKeys)
            let report=XCTAttachment(data:json,uniformTypeIdentifier:"public.json")
            report.name=tag+"-info"
            report.lifetime = .keepAlways
            add(report)
            print("MENU_RESULT:",tag,items.count,error)
        }
        func point(_ x:CGFloat,_ y:CGFloat)-> XCUICoordinate {
            app.coordinate(withNormalizedOffset:CGVector(dx:0,dy:0)).withOffset(CGVector(dx:x,dy:y))
        }
        func regions()-> Regions? {
            let item=app.descendants(matching:.any)["study.regions"].firstMatch
            guard item.exists, let source=item.value as? String else {return nil}
            return try? JSONDecoder().decode(Regions.self,from:Data(source.utf8))
        }
        func menuItem(_ label:String)->XCUIElement {
            let matches=NSPredicate(format:"label BEGINSWITH[c] %@",label)
            let button=app.buttons.matching(matches).firstMatch
            if button.exists {return button}
            return app.menuItems.matching(matches).firstMatch
        }
        func control(_ code:String)->XCUIElement { app.buttons[code].firstMatch }
        func tapTarget(_ code:String)->Bool {
            let c=control(code)
            if c.waitForExistence(timeout:4) && c.isHittable {
                c.tap()
                return true
            }
            guard let hit=regions()?.overlays[code],hit.count==4 else {return false}
            let x=CGFloat(hit[0])+CGFloat(hit[2])*0.5, y=CGFloat(hit[1])+CGFloat(hit[3])*0.5
            guard app.frame.contains(CGPoint(x:x,y:y)) else {return false}
            point(x,y).tap()
            return true
        }
        func pressMessage(_ id:String)->Bool {
            let expected=["t2":"Can you review the timeline", "t3":"First pass at the cover", "t6":"Campaign deck for Monday", "long":"Notes from Thursday","t1":"Kicking off the mobile pass","r1":"The table can stay above"]
            if let title=expected[id] {
                let element=app.webViews.firstMatch.staticTexts.matching(NSPredicate(format:"label CONTAINS[c] %@",title)).firstMatch
                if element.exists,let f=try? element.snapshot().frame {
                    let viewport=app.frame
                    let bottom=regions().map {CGFloat($0.card[1])} ?? viewport.height-103
                    if f.minY+11>viewport.height*0.12 && f.minY+17<bottom && f.width>12 {
                        let x=min(viewport.width-32, f.minX+min(74,f.width/2))
                        point(x,f.minY+11).press(forDuration:0.92)
                        return true
                    }
                }
            }
            guard let region=regions(),let row=region.messages[id],row.count==4 else {return false}
            let y0=max(CGFloat(row[1])+16,app.frame.height>780 ? 124:88)
            let y1=min(CGFloat(row[1]+row[3])-8,CGFloat(region.card[1])-7)
            guard y1>y0+3 else {return false}
            let x=app.frame.width*0.62, y=min(y0+23,(y0+y1)/2)
            print("MENU_PRESS",id,x,y)
            point(x,y).press(forDuration:0.91)
            return true
        }
        let environment=ProcessInfo.processInfo.environment
        let group=try XCTUnwrap(environment["MENU_GROUP"])
        let size=String(group.split(separator:"-").first ?? "standard")
        let theme=group.hasSuffix("-dark") ? "dark":"light"
        let record=environment["MENU_RECORD"]=="1"
        func visible(_ c:XCUIElement) -> CGRect? {
            guard c.exists,let f=try? c.snapshot().frame else{return nil}
            guard !f.isNull, !f.isInfinite, f.width>1, f.height>2, f.minY>=8, f.maxY<app.frame.maxY-4 else{return nil}
            return c.isHittable ? f : nil
        }
        func operate(_ label:String, _ tag:String, tap:Bool=true, search:Bool=false) -> Bool {
            var last:CGFloat?
            let limit=search ? 5:1
            for idx in 0...limit {
                let e=menuItem(label)
                let frame=visible(e)
                if let f=frame {
                    if !search || idx==limit || last.map({abs($0-f.midY)<1.1})==true {
                        if search { snap(tag+"-end") }
                        if tap {e.tap();settle(0.9)}
                        return true
                    }
                }
                last=frame?.midY
                if idx==limit {break}
                if !search {settle(0.75);continue}
                let w=app.frame.width,h=app.frame.height
                let fallback = min(h-94,h*0.788)
                var origin=CGPoint(x:w*0.5,y:fallback)
                if let f=frame {
                    origin=CGPoint(x:f.midX,y:max(f.midY-8,70))
                } else if let outline=try? app.snapshot() {
                    var candidates=[CGRect]()
                    func collect(_ node:any XCUIElementSnapshot) {
                        let f=node.frame
                        if (node.elementType == .button || node.elementType == .menuItem)
                            && f.minY>60 && f.maxY<h-18 && f.width>108
                            && ["View context","Copy link","Send link","Unfollow","Follow","Save for later","Mark as unread","Edit","Issue DSH","Copy text"].contains(where:{node.label.hasPrefix($0)}) {
                            candidates.append(f)
                        }
                        for child in node.children { collect(child) }
                    }
                    collect(outline)
                    if let f=candidates.max(by:{$0.maxY<$1.maxY}) {
                        origin=CGPoint(x:f.midX,y:f.midY)
                    }
                }
                let finish=max(CGFloat(68),origin.y-h*0.30)
                point(origin.x,origin.y).press(forDuration:0.06,
                    thenDragTo:point(origin.x,finish),withVelocity:.slow,thenHoldForDuration:0.18)
                settle(0.71)
                snap(tag+"-slide-"+String(idx))
            }
            snap(tag+"-unreached",error:label)
            return false
        }
        func outside(){
            point(4,app.frame.height*0.39).tap()
            settle(0.95)
        }
        func audit(_ tag:String) throws {
            guard #available(iOS 17.0,*) else {return}
            var findings=[[String:Any]]()
            try app.performAccessibilityAudit(for:.all){ issue in
                var item:[String:Any]=["summary":issue.compactDescription,"detail":issue.detailedDescription]
                if let element=issue.element,element.exists {
                    item["element"]=element.label
                    item["frame"]=String(describing:element.frame)
                }
                findings.append(item)
                return true
            }
            let data=try JSONSerialization.data(withJSONObject:["id":tag,"items":findings],options:.sortedKeys)
            let json=XCTAttachment(data:data,uniformTypeIdentifier:"public.json")
            json.name="ax-"+tag
            json.lifetime = .keepAlways
            add(json)
            print("MENU_AUDIT",tag,findings.count)
        }
        func perform(_ task:Scene) throws {
            let tag=size+"-"+task.id+"-"+theme
            let scene=task.id.split(separator:"-").first ?? ""
            var movie=false
            print("MENU_BEGIN",tag)
            app.launchArguments=["-AppleLanguages","(en)","-AppleLocale","en_US","-MenuDebug","1","-MenuScreen",task.page]+task.extra
            if let focus=task.focus {app.launchArguments+=["-MenuFocus",focus]}
            app.launchEnvironment=["MENU_CASE":tag]
            app.launch()
            defer {
                if movie {try? configure("stop")}
                app.terminate()
            }
            let field=app.webViews.firstMatch.textViews.firstMatch
            guard field.waitForExistence(timeout:25) else {snap(tag+"-missing",error:"input");return}
            settle(1.1)
            if record && ["m1","m7","m9"].contains(String(scene)) {
                try configure("film-"+task.id)
                movie=true
            }
            if task.keyboard {
                field.tap()
                if !app.keyboards.firstMatch.waitForExistence(timeout:5) {field.tap()}
                guard app.keyboards.firstMatch.waitForExistence(timeout:12) else {snap(tag+"-missing",error:"keyboard");return}
                settle(0.9)
                if scene=="m7" || scene=="m9" { field.typeText("Looks good.");settle(0.75) }
            }
            snap(tag+"-ready")
            if scene=="m11" {return}
            if scene=="m12" && task.id != "m12-open" {try audit(tag);return}
            if let target=task.target {
                if !tapTarget(target){snap(tag+"-missing",error:target);return}
            } else if let focus=task.focus {
                if !pressMessage(focus){snap(tag+"-missing",error:"message-"+focus);return}
            }
            settle(0.92)
            snap(tag+"-open")
            switch scene {
            case "m1":
                _=operate("Create new issue",tag,tap:false,search:true)
                outside()
                snap(tag+"-closed")
            case "m2":
                guard operate("Delete",tag,search:true) else{return}
                snap(tag+"-alert")
                let alert=app.alerts.firstMatch
                guard alert.waitForExistence(timeout:4) else{snap(tag+"-noalert",error:"Delete");return}
                alert.buttons["Cancel"].tap()
                settle(0.88)
                snap(tag+"-cancel")
                guard pressMessage("t2") else{snap(tag+"-lost",error:"t2");return}
                settle(0.85)
                guard operate("Delete",tag+"-again",search:true) else{return}
                guard alert.waitForExistence(timeout:4) else{snap(tag+"-noalert2",error:"Confirm");return}
                alert.buttons["Delete"].tap()
                settle(0.7)
                snap(tag+"-removed")
            case "m4":
                outside()
                guard tapTarget("menu.bar.more") else{snap(tag+"-missing-more",error:"menu.bar.more");return}
                settle()
                snap(tag+"-bar")
                outside()
                let reaction=app.webViews.firstMatch.buttons.matching(NSPredicate(format:"label CONTAINS %@","👍")).firstMatch
                guard reaction.exists,let bounds=visible(reaction) else{
                    snap(tag+"-reaction-missing",error:"Reaction")
                    return
                }
                point(bounds.midX,bounds.midY).press(forDuration:0.94)
                settle()
                snap(tag+"-reaction")
            case "m5":
                guard operate("Issue DSH-001",tag,search:true) else{return}
                snap(tag+"-issue")
                guard operate("Change status",tag+"-sub") else{return}
                snap(tag+"-status")
                if task.id=="m5-files" {
                    guard operate("Completed",tag+"-selection") else{return}
                    snap(tag+"-desktop")
                }
            case "m6":
                guard operate("In progress",tag+"-status") else{return}
                snap(tag+"-picked")
                for (identifier,title) in [("priority","High"),("assignee","Mina Kim")] {
                    guard tapTarget("thread.issue."+identifier) else{snap(tag+"-missing-"+identifier,error:identifier);return}
                    settle(0.8)
                    snap(tag+"-"+identifier)
                    guard operate(title,tag+"-"+identifier) else{return}
                    snap(tag+"-"+identifier+"-selected")
                }
            case "m7":
                outside()
                snap(tag+"-closed")
            case "m8":
                guard operate("In progress",tag+"-status") else{return}
                snap(tag+"-picked")
                guard tapTarget("compose.priority") else{snap(tag+"-missing-priority",error:"Priority");return}
                settle(0.8)
                snap(tag+"-priority")
                guard operate("High",tag+"-selection") else{return}
                snap(tag+"-selected")
            case "m10":
                guard operate("Reply",tag) else{return}
                settle(1.0)
                snap(tag+"-reply")
            case "m12":
                try audit(tag)
            default:break
            }
        }
        let standard=size=="standard"
        let cases=["checks","files","data","draft","none"]
        var steps=[
            Scene(id:"m1",page:"channel",focus:"t3"),
            Scene(id:"m2",page:"channel",focus:"t2")
        ]
        if standard {
            steps+=[Scene(id:"m3",page:"channel",focus:"long"),Scene(id:"m4",page:"thread",focus:"t1")]
        }
        steps+=cases.map{value in Scene(id:"m5-"+value,page:"thread",focus:"t1",extra:["-MenuIssue",value])}
        if standard {steps.append(Scene(id:"m6",page:"thread",target:"thread.issue.status"))}
        steps+=[
            Scene(id:"m7",page:"channel",target:"compose.attach",keyboard:true),
            Scene(id:"m8",page:"issue",target:"compose.status",keyboard:true)
        ]
        if standard {
            steps+=[
                Scene(id:"m9-blur",page:"channel",focus:"t6",keyboard:true),
                Scene(id:"m9-keep",page:"channel",focus:"t6",keyboard:true,extra:["-MenuTypingPress","keep"]),
                Scene(id:"m10",page:"thread",focus:"r1"),
                Scene(id:"m11-hidden",page:"channel",keyboard:true),
                Scene(id:"m11-system",page:"channel",keyboard:true,extra:["-MenuAccessory","system"]),
                Scene(id:"m12-channel",page:"channel"),
                Scene(id:"m12-thread",page:"thread"),
                Scene(id:"m12-issue",page:"issue"),
                Scene(id:"m12-open",page:"channel",focus:"t3")
            ]
        }
        let argument=size=="standard" ? "large":(size=="larger" ? "extra-extra-extra-large":"accessibility-extra-extra-extra-large")
        if !standard {try configure(argument)}
        if theme=="dark" {try configure(theme)}
        settle(1.45)
        let selected=Set((environment["MENU_CASES"] ?? "").split(separator:",").map(String.init))
        for task in steps where selected.isEmpty || selected.contains(task.id) {
            try perform(task)
        }
    }
}
