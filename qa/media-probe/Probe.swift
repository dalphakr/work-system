import AVFAudio
import UIKit
import WebKit

// Simulator-only. Never connect to a workspace or request audio playback.
@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ app: UIApplication,
                     configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Metadata", sessionRole: session.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate, WKNavigationDelegate {
    var window: UIWindow?
    private let folder = FileManager.default.urls(for:.documentDirectory,in:.userDomainMask)[0]
    private var records = [[String:Any]]()

    private func step(_ label:String) {
        try? label.write(to:folder.appendingPathComponent("step.txt"), atomically:true, encoding:.utf8)
    }
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let ws = scene as? UIWindowScene else { return }
        step("Window")
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = .all
        step("Creating browser")
        let browser = WKWebView(frame: .zero, configuration: config)
        let screen = UIViewController()
        screen.view = browser
        window = UIWindow(windowScene: ws)
        window?.rootViewController = screen
        window?.makeKeyAndVisible()
        browser.navigationDelegate = self
        step("Loading bundle")
        browser.loadFileURL(Bundle.main.bundleURL.appendingPathComponent("index.html"),
                            allowingReadAccessTo:Bundle.main.bundleURL)
    }

    private func report(_ error: Error) {
        try? String(describing:error).write(to:folder.appendingPathComponent("failure.txt"),atomically:true,encoding:.utf8)
    }
    func webView(_ webView:WKWebView,didFailProvisionalNavigation navigation:WKNavigation!,withError error:Error) {
        report(error)
    }
    func webView(_ webView:WKWebView,didFail navigation:WKNavigation!,withError error:Error) {
        report(error)
    }

    func webView(_ browser: WKWebView, didFinish navigation: WKNavigation!) {
        step("Loaded")
        Task {
            do {
                for (ext,mime) in [("wav","audio/wav"),("m4a","audio/mp4"),("flac","audio/flac")] {
                    step("Reading "+ext)
                    let src=Bundle.main.bundleURL.appendingPathComponent("silence."+ext)
                    guard FileManager.default.fileExists(atPath:src.path) else {continue}
                    let bytes = try Data(contentsOf:src)
                    let tmp = folder.appendingPathComponent("download.tmp")
                    try bytes.write(to:tmp,options:.atomic)
                    for file in [src,tmp] {
                        do {
                            let audio = try AVAudioFile(forReading:file)
                            let rate = audio.fileFormat.sampleRate
                            let duration = rate>0 ? Double(audio.length)/rate : -1
                            records.append(["kind":"native", "format":ext, "filename":file.lastPathComponent, "seconds":duration])
                        } catch {
                            records.append(["kind":"native", "format":ext, "filename":file.lastPathComponent, "error":String(describing:error)])
                        }
                    }
                    try? FileManager.default.removeItem(at:tmp)
                    let script=try String(contentsOf:Bundle.main.bundleURL.appendingPathComponent("passive.js"),encoding:.utf8)
                    step("Measuring "+ext)
                    let value = try await browser.callAsyncJavaScript(script,
                         arguments:["payload":bytes.base64EncodedString(),"mime":mime],in:nil,contentWorld:.page)
                    records.append(["kind":"webkit", "format":ext, "result":value ?? NSNull()])
                }
                step("Saving")
                let data = try JSONSerialization.data(withJSONObject:records,options:[.prettyPrinted,.sortedKeys])
                try data.write(to:folder.appendingPathComponent("observations.json"),options:.atomic)
            } catch {
                try? String(describing:error).write(to:folder.appendingPathComponent("failure.txt"),atomically:true,encoding:.utf8)
            }
        }
    }
}
