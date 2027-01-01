// The app's network sessions are private to it, so tests cannot hand them a stub. Inside the
// compiled app engine this type takes the place of Foundation's URLSession and sends every request
// to the stub. Linux check only.
import Foundation

final class URLSession: Sendable {
    nonisolated(unsafe) static var stub: URLProtocol.Type?
    static let shared = URLSession(configuration: .ephemeral)

    private let real: FoundationNetworking.URLSession

    init(configuration: URLSessionConfiguration) {
        configuration.protocolClasses = Self.stub.map { [$0] } ?? []
        real = FoundationNetworking.URLSession(configuration: configuration)
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) { try await real.data(for: request) }
}
