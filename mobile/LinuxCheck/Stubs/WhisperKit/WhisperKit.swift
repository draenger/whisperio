// Stand-in for the WhisperKit package (CoreML), for tests on Linux only. Every call throws.
import Foundation

public struct NotOnLinux: Error {}

public struct WhisperKitConfig {
    public init(model: String?, modelFolder: String?, verbose: Bool, prewarm: Bool, load: Bool, download: Bool) {}
}

public struct TranscriptionResult: Sendable { public var text: String }

public final class WhisperKit {
    public init(_ config: WhisperKitConfig) async throws { throw NotOnLinux() }
    public func transcribe(audioPath: String) async throws -> [TranscriptionResult] { throw NotOnLinux() }
    public static func download(variant: String, downloadBase: URL?,
                                progressCallback: (@Sendable (Progress) -> Void)?) async throws -> URL { throw NotOnLinux() }
}
