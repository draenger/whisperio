// The app's network sessions are private to it, so tests cannot hand them a stub. Inside the
// compiled app engine this type takes the place of Foundation's URLSession and sends every request
// to the stub, or to the real network (loopback only, the container has no other) without one.
// Linux check only.
import Foundation

final class URLSession: Sendable {
    nonisolated(unsafe) static var stub: URLProtocol.Type?
    static let shared = URLSession(configuration: .ephemeral)

    init(configuration: URLSessionConfiguration) {}

    /// A session of its own for every request, so that `stub` can change between tests. On Apple
    /// systems the delegate of a request is asked about redirects; Foundation on Linux asks only the
    /// delegate of the session, so `Answer` passes the question on.
    func data(for request: URLRequest, delegate: (any URLSessionTaskDelegate)? = nil) async throws -> (Data, URLResponse) {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = Self.stub.map { [$0] } ?? configuration.protocolClasses
        let answer = Answer(delegate)
        let session = FoundationNetworking.URLSession(configuration: configuration, delegate: answer, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        return try await withCheckedThrowingContinuation {
            answer.continuation = $0
            session.dataTask(with: request).resume()
        }
    }
}

private final class Answer: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    var continuation: CheckedContinuation<(Data, URLResponse), any Error>?
    private let redirects: (any URLSessionTaskDelegate)?
    private var data = Data()
    init(_ redirects: (any URLSessionTaskDelegate)?) { self.redirects = redirects }

    func urlSession(_ session: FoundationNetworking.URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        guard let redirects else { return completionHandler(request) }
        redirects.urlSession(session, task: task, willPerformHTTPRedirection: response, newRequest: request, completionHandler: completionHandler)
    }

    func urlSession(_ session: FoundationNetworking.URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        self.data.append(data)
    }

    func urlSession(_ session: FoundationNetworking.URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        if let response = task.response, error == nil {
            continuation?.resume(returning: (data, response))
        } else {
            continuation?.resume(throwing: error ?? URLError(.unknown))
        }
        continuation = nil
    }
}
