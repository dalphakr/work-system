final class PhoneFlow: XCTestCase {
    @MainActor
    func testPlatformFindings() throws {
        guard #available(iOS 17.0, *) else { throw XCTSkip("The audit needs iOS 17.") }
        let p = Phone(self)
        try p.launch()
        let types: XCUIAccessibilityAuditType = [
            .action, .contrast, .hitRegion, .textClipped, .sufficientElementDescription, .trait
        ]
        @MainActor func audit(_ key:String) throws {
            p.waitUntilLoaded()
            p.capture(key)
            var observations:[[String:Any]] = []
            try p.app.performAccessibilityAudit(for: types) { issue in
                var item:[String:Any]=["audit":String(describing:issue.auditType),
                                       "summary":issue.compactDescription,
                                       "detail":issue.detailedDescription]
                if let element=issue.element, element.exists {
                    item["label"] = String(element.label.prefix(120))
                    item["control"] = element.identifier
                    item["bounds"] = String(describing: element.frame)
                }
                observations.append(item)
                // Record every issue for the reviewer. An executed audit
                // is not a pass, and unresolved issues are not discarded.
                return true
            }
            let data=try JSONSerialization.data(withJSONObject:["screen":key,"items":observations], options:[.sortedKeys])
            let report=XCTAttachment(data:data,uniformTypeIdentifier:"public.json")
            report.name="inventory-"+key
            report.lifetime = .keepAlways
            self.add(report)
            print("AX_CAPTURE",key,observations.count)
        }
        try audit("03-home")
        p.tab("Messages")
        p.wait(p.button("Anna Park"),"Direct message list")
        try audit("11-directs")
        p.tab("Notifications")
        p.wait(p.button("Notification actions"),"Activity")
        try audit("15-activity")
        p.tab("Files")
        p.wait(p.button("Dashboard"),"Project")
        try audit("53-files")
        p.tab("Data")
        p.wait(p.button("Warehouse"),"Database")
        try audit("64-data")
        p.tab("Home")
        p.discussion()
        try audit("25-channel")
        p.text("Kicking off the mobile pass").tap()
        p.text("The table can stay above")
        try audit("30-thread")
        let input=p.wait(p.web.textViews.firstMatch,"Reply")
        input.tap()
        p.wait(p.app.keyboards.firstMatch,"Keyboard")
        input.typeText("The review is ready.")
        try audit("46-draft")
    }
}
