// Stand-in for Apple's Speech framework, for tests on Linux only. No recognizer is ever available,
// so Apple Speech reports itself as not configured.
import Foundation

public enum SFSpeechRecognizerAuthorizationStatus: Sendable { case notDetermined, denied, restricted, authorized }

public final class SFSpeechRecognizer: @unchecked Sendable {
    public init?(locale: Locale) { return nil }
    public var isAvailable: Bool { false }
    public var supportsOnDeviceRecognition: Bool { false }
    public static func authorizationStatus() -> SFSpeechRecognizerAuthorizationStatus { .notDetermined }
    public func recognitionTask(with request: SFSpeechURLRecognitionRequest,
                                resultHandler: @escaping (SFSpeechRecognitionResult?, Error?) -> Void) -> SFSpeechRecognitionTask {
        SFSpeechRecognitionTask()
    }
}

public final class SFSpeechURLRecognitionRequest {
    public var shouldReportPartialResults = true
    public var requiresOnDeviceRecognition = false
    public var contextualStrings: [String] = []
    public init(url: URL) {}
}

public final class SFTranscription { public var formattedString: String { "" } }
public final class SFSpeechRecognitionResult {
    public var isFinal: Bool { false }
    public var bestTranscription: SFTranscription { SFTranscription() }
}
public final class SFSpeechRecognitionTask: @unchecked Sendable { public func cancel() {} }
