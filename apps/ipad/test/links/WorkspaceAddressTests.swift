import Foundation

@main enum WorkspaceAddressTests {
    static func main() {
        var inbox = WorkspaceAddress()
        func link(_ address: String) -> URL {
            var url = URLComponents(string: "worksystem://open")!
            url.queryItems = [URLQueryItem(name: "url", value:address)]
            return url.url!
        }
        for target in [
            "https://workspace.example/threads/example",
            "https://workspace.example/#/channel/example",
            "http://studio.local:4321/projects/example/files/a%20b?ref=main",
            "https://workspace.example/invite/a%2Bb",
            "https://workspace.example/reset/token",
            "https://workspace.example/data/orders/sql?query=a%20b%2Bc"
        ] {
            inbox.receive(link(target))
            precondition(inbox.hasAddress)
            precondition(inbox.take() == target)
            precondition(inbox.take() == nil)
        }
        inbox.receive(link("https://first.example"))
        inbox.receive(link("https://second.example"))
        for target in [
            "https://user:credential@bad.example/", "data:text/plain,no", "mailto:a@bad.example",
            "https://bad.example:99999", "/threads/id", "https://bad.example//other.example",
            "https://bad.example\n", "https://bad.example\\@other.example", "worksystem://open?url=test",
        ] { inbox.receive(link(target)) }
        for invalid in [
            "https://open?url=https://bad.example", "worksystem://open:80?url=https://bad.example",
            "worksystem://open?url=https://one.example&url=https://two.example",
            "worksystem://open?url=https://one.example#extra", "worksystem://other?url=https://bad.example"
        ] { inbox.receive(URL(string:invalid)!) }
        precondition(inbox.take() == "https://second.example")
        precondition(!inbox.hasAddress)
        print("Cold and warm workspace links, exact decoding and single consumption passed.")
    }
}
