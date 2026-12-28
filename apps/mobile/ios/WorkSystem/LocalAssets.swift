import Foundation
import UniformTypeIdentifiers
import WebKit

/// Keep server pages and uploaded content outside the document that owns the bridge.
final class LocalAssets: NSObject, WKURLSchemeHandler {
    static let scheme = "work-system-mobile"
    static let host = "bundle"
    static let page = URL(string: "\(scheme)://\(host)/index.html")!

    static func allows(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == scheme && url.host == host &&
            url.user == nil && url.password == nil && url.port == nil
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url, Self.allows(url),
              urlSchemeTask.request.httpMethod == "GET",
              let resource = Bundle.main.resourceURL else {
            urlSchemeTask.didFailWithError(URLError(.unsupportedURL))
            return
        }
        let folder = resource.appendingPathComponent("dist", isDirectory: true).standardizedFileURL
        let file = folder.appendingPathComponent(url.path).standardizedFileURL
        guard file.path.hasPrefix(folder.path + "/"),
              let content = try? Data(contentsOf: file, options: .mappedIfSafe) else {
            urlSchemeTask.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let mime: String
        switch file.pathExtension {
        case "mjs", "js": mime = "text/javascript"
        case "html": mime = "text/html"
        case "css": mime = "text/css"
        case "json": mime = "application/json"
        case "wasm": mime = "application/wasm"
        case "woff2": mime = "font/woff2"
        default: mime = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        }
        // WebKit can assign an opaque origin to modules loaded on a custom scheme. Only
        // immutable application assets are served here, never session or file responses.
        guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                            headerFields: [
                                                "Content-Type": mime + (mime.hasPrefix("text/") ? "; charset=utf-8" : ""),
                                                "Content-Length": String(content.count),
                                                "Access-Control-Allow-Origin": "*",
                                                "X-Content-Type-Options": "nosniff"
                                            ]) else {
            urlSchemeTask.didFailWithError(URLError(.badServerResponse))
            return
        }
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(content)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) { }
}
