import Foundation
import Testing
@testable import WhisperioKit

@Suite struct OpenAIModelsTests {
    private static let server = "https://llm.example.com/v1"

    /// Settings as an older version saved them.
    private func saved(_ fields: [String: Any?]) throws -> WhisperioSettings {
        var json = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(WhisperioSettings())) as? [String: Any])
        for (name, value) in fields { json[name] = value }
        return try JSONDecoder().decode(WhisperioSettings.self, from: JSONSerialization.data(withJSONObject: json))
    }

    @Test(arguments: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4o-mini-2024-07-18", "gpt-5-nano", "o3-mini", ""])
    func aSavedTextModelThatEndsIsReplaced(_ old: String) throws {
        #expect(try saved(["chatModel": old]).chatModel.isEmpty)   // the default
        #expect(try saved(["chatModel": old, "openAIBaseURL": "https://api.openai.com/v1"]).chatModel.isEmpty)
        #expect(OpenAIModels.currentText(old, at: "") == "gpt-6-luna")
        #expect(try saved(["chatModel": old, "openAIBaseURL": Self.server]).chatModel == old)
    }

    @Test(arguments: ["gpt-6-astra", "gpt-5.4-nano", "gpt-4o-audio", "my-gpt-4o"])
    func otherModelsStay(_ model: String) throws {
        #expect(try saved(["chatModel": model, "whisperModel": model]).chatModel == model)
        #expect(OpenAIModels.currentSpeech(model, at: "") == model)
    }

    @Test(arguments: ["whisper-1", "gpt-4o-transcribe", "gpt-4o-mini-transcribe"])
    func aSavedSpeechModelThatEndsIsReplaced(_ old: String) throws {
        #expect(try saved(["whisperModel": old]).whisperModel == "gpt-transcribe")
        #expect(try saved(["whisperModel": old, "openAIBaseURL": Self.server]).whisperModel == old)
        #expect(try saved([:]).whisperModel.isEmpty)   // not chosen stays not chosen
    }

    @Test func slotsThatBecameTheSameAreOne() throws {
        let order = [["provider": "openai", "model": "whisper-1"], ["provider": "groq", "model": "whisper-large-v3"],
                     ["provider": "openai", "model": "gpt-4o-transcribe"], ["provider": "openai", "model": ""]]
        #expect(try saved(["modelOrder": order]).modelOrder == [
            ProviderSlot(provider: .openAI, model: "gpt-transcribe"), ProviderSlot(provider: .groq, model: "whisper-large-v3")])
        #expect(try saved(["modelOrder": order, "openAIBaseURL": Self.server]).modelOrder.count == 4)
    }

    /// A version without this field asked every server for gpt-4o-mini.
    @Test func settingsWithoutATextModelKeepWhatTheServerWasAskedFor() throws {
        for (address, model) in [(Self.server, "gpt-4o-mini"), ("", "gpt-6-luna")] {
            let s = try saved(["chatModel": nil, "openAIBaseURL": address])
            #expect(OpenAIModels.currentText(s.chatModel, at: s.openAIBaseURL) == model)
        }
        #expect(OpenAIModels.textChoices(at: "") == ["gpt-6-luna"])
        #expect(OpenAIModels.textChoices(at: Self.server).first == "gpt-4o-mini")
    }

    @Test func onlyOpenAIItselfIsOpenAI() {
        for address in ["", "  ", "https://api.openai.com/v1", "https://API.OpenAI.com"] { #expect(OpenAIModels.isOpenAI(address)) }
        for address in [Self.server, "https://api.openai.com.example.com", "http://192.168.1.2:8080/v1"] { #expect(!OpenAIModels.isOpenAI(address)) }
        #expect(OpenAIModels.currentSpeech("", at: Self.server) == "whisper-1")
        #expect(OpenAIModels.currentText("", at: Self.server) == "gpt-4o-mini")
    }
}
