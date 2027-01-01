// Stand-ins for the on-device text model (LocalLLMModelManager, LocalLLMChatClient), which need the
// LLM package and key-value observing. They deal with text, never with audio. Linux check only.
import WhisperioKit

@MainActor
final class LocalLLMModelManager {
    static let shared = LocalLLMModelManager()
    func isDownloaded(_ id: String) -> Bool { false }
}

final class LocalLLMChatClient: ChatLLM {
    init(modelID: String) {}
    var isConfigured: Bool { false }
    func complete(messages: [ChatMessage], model: String, temperature: Double) async throws -> String { "" }
}
