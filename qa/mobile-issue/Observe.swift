import Foundation
import XCTest

// Exercise the exact same UI that ships in the application. The test process
// waits while the isolated workspace reads back the issue, pull and replies.
extension PhoneFlow {
    @MainActor
    func recordRefusal() throws {
        let endpoint = try XCTUnwrap(ProcessInfo.processInfo.environment["MOBILE_ISSUE_OBSERVER"])
        guard endpoint.hasPrefix("http://127.0.0.1:") else { throw URLError(.badURL) }
        let url = try XCTUnwrap(URL(string:endpoint))
        let observation = expectation(description:"Read back the stored issue")
        var request = URLRequest(url:url)
        request.httpMethod = "POST"
        URLSession.shared.dataTask(with:request) { _,response,error in
            XCTAssertNil(error)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode,204)
            observation.fulfill()
        }.resume()
        wait(for:[observation],timeout:30)
    }
}
