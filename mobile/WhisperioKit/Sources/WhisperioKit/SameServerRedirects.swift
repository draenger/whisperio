import Foundation

/// Follows a redirect only within the server the user entered: same scheme, host and port. Anything
/// else would hand the audio, the text or the key to an address nobody agreed to. A redirect that is
/// not followed comes back as an ordinary answer with its 3xx status.
public final class SameServerRedirects: NSObject, URLSessionTaskDelegate, Sendable {
    public static let shared = SameServerRedirects()

    public func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                           newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        let from = BaseURLPolicy.server(of: response.url?.absoluteString ?? "")
        let to = BaseURLPolicy.server(of: request.url?.absoluteString ?? "")
        completionHandler(!from.isEmpty && from == to ? request : nil)
    }

    /// What to tell the user, or nil for an answer that is not a redirect.
    public static func refusal(status: Int) -> String? {
        guard (300..<400).contains(status) else { return nil }
        return "The server pointed to another address (HTTP \(status)). Whisperio sent nothing there. " +
            "If you trust that address, enter it in Settings."
    }
}
