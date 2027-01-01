import Foundation
import Testing
import WhisperioKit
@testable import AppEngine

/// Which model is asked for, and what happens when it is refused. In the same suite as the
/// recipient tests, because all of them share the network stub.
extension AudioRecipientTests {
    private static let before = OpenAIModels.oldSpeechEnds.addingTimeInterval(-1)
    private static let missing = #"{"error":{"message":"no such model","code":"model_not_found"}}"#
    private static let hello = #"{"text":"hello"}"#
    private static let answer = #"{"choices":[{"message":{"content":"clean"}}]}"#
    private var message: [ChatMessage] { [ChatMessage(role: "user", content: "text")] }

    private func openAI(model: String = "", baseURL: String = "", language: String = "pl", now: Date = AudioRecipientTests.before) -> OpenAIProvider {
        OpenAIProvider(apiKey: "k", baseURL: baseURL, model: model, language: language, now: now)
    }

    private static func field(_ name: String, in body: String) -> String? {
        body.components(separatedBy: "name=\"\(name)\"\r\n\r\n").dropFirst().first?.components(separatedBy: "\r\n").first
    }

    // MARK: - Dictation with OpenAI

    @Test(arguments: ["", "whisper-1", "gpt-transcribe"])
    func dictationAsksForTheNewModel(_ saved: String) async throws {
        ScriptedAnswers.start([(200, Self.hello)])
        #expect(try await openAI(model: saved).transcribe(clip) == "hello")
        let body = try #require(ScriptedAnswers.bodies.first)
        #expect(ScriptedAnswers.bodies.count == 1)
        #expect(Self.field("model", in: body) == "gpt-transcribe")
        #expect(Self.field("languages[]", in: body) == "pl")
        #expect(Self.field("language", in: body) == nil)   // both together are refused
    }

    @Test(arguments: [400, 404])
    func theOldModelIsTriedOnceWhileItExists(_ status: Int) async throws {
        ScriptedAnswers.start([(status, Self.missing), (200, Self.hello)])
        #expect(try await openAI().transcribe(clip) == "hello")
        #expect(ScriptedAnswers.bodies.map { Self.field("model", in: $0) } == ["gpt-transcribe", "gpt-4o-transcribe"])
        #expect(Self.field("language", in: ScriptedAnswers.bodies[1]) == "pl")

        ScriptedAnswers.start([(status, Self.missing), (200, Self.hello)])
        await #expect(throws: (any Error).self) { try await openAI(now: OpenAIModels.oldSpeechEnds).transcribe(clip) }
        #expect(ScriptedAnswers.bodies.count == 1)
    }

    @Test func aWrongKeyIsNotTriedTwice() async {
        ScriptedAnswers.start([(401, "{}"), (200, Self.hello)])
        await #expect(throws: (any Error).self) { try await openAI().transcribe(clip) }
        #expect(ScriptedAnswers.bodies.count == 1)
    }

    @Test func anotherServerIsAskedAsBefore() async throws {
        ScriptedAnswers.start([(200, Self.hello), (404, "{}"), (200, Self.hello)])
        let server = openAI(baseURL: "https://stt.example.com/v1")
        _ = try await server.transcribe(clip)
        #expect(Self.field("model", in: ScriptedAnswers.bodies[0]) == "whisper-1")
        #expect(Self.field("language", in: ScriptedAnswers.bodies[0]) == "pl")
        await #expect(throws: (any Error).self) { try await server.transcribe(clip) }
        #expect(ScriptedAnswers.bodies.count == 2)
    }

    // MARK: - Conversations with OpenAI

    @Test func aConversationSaysWhoCanTellSpeakersApart() async {
        ScriptedAnswers.start([(200, #"{"text":"hi","segments":[]}"#)])
        _ = try? await openAI().transcribeDiarized(clip)
        #expect(Self.field("chunking_strategy", in: ScriptedAnswers.bodies[0]) == "auto")   // refused without it over 30 s
        for (status, body, now) in [(404, "{}", Self.before), (400, Self.missing, Self.before), (400, "{}", OpenAIModels.oldSpeechEnds)] {
            ScriptedAnswers.start([(status, body)])
            let error = await #expect(throws: NSError.self) { try await openAI(now: now).transcribeDiarized(clip) }
            #expect(error?.localizedDescription == OpenAIProvider.noSpeakers)
            #expect(ScriptedAnswers.bodies.count == 1)
        }
        ScriptedAnswers.start([(400, "{}")])   // some other complaint, while the model exists
        let error = await #expect(throws: NSError.self) { try await openAI().transcribeDiarized(clip) }
        #expect(error?.localizedDescription != OpenAIProvider.noSpeakers)
    }

    // MARK: - Rewrites and summaries

    private func json(_ i: Int) throws -> [String: Any] {
        try #require(try JSONSerialization.jsonObject(with: Data(ScriptedAnswers.bodies[i].utf8)) as? [String: Any])
    }

    @Test func rewritesUseTheNewModelWithoutThinkingOrTemperature() async throws {
        ScriptedAnswers.start([(200, Self.answer)])
        let chat = OpenAIChatClient(apiKey: "k", baseURL: "")
        #expect(try await chat.complete(messages: message, model: "gpt-4o-mini", temperature: 0) == "clean")
        #expect(try json(0)["model"] as? String == "gpt-6-luna")
        #expect(try json(0)["reasoning_effort"] as? String == "none")
        #expect(try json(0)["temperature"] == nil)
    }

    @Test(arguments: [#"{"message":{"content":"The first ha"},"finish_reason":"length"}"#, #"{"message":{"content":"x"},"finish_reason":"content_filter"}"#,
                      #"{"message":{"content":null,"refusal":"No."},"finish_reason":"stop"}"#])
    func halfAnAnswerIsAnError(_ choice: String) async {
        ScriptedAnswers.start([(200, #"{"choices":["# + choice + "]}")])
        let chat = OpenAIChatClient(apiKey: "k", baseURL: "")
        await #expect(throws: (any Error).self) { try await chat.complete(messages: message, model: "", temperature: 0) }
    }

    @Test func aRefusedFieldIsLeftOutOnce() async throws {
        let refusal = #"{"error":{"code":"unsupported_parameter","message":"reasoning_effort"}}"#
        ScriptedAnswers.start([(400, refusal), (200, Self.answer)])
        let chat = OpenAIChatClient(apiKey: "k", baseURL: "")
        #expect(try await chat.complete(messages: message, model: "", temperature: 0) == "clean")
        #expect(try json(1)["reasoning_effort"] == nil)
        ScriptedAnswers.start([(400, refusal), (400, refusal), (200, Self.answer)])
        await #expect(throws: (any Error).self) { try await chat.complete(messages: message, model: "", temperature: 0) }
        #expect(ScriptedAnswers.bodies.count == 2)
    }

    @Test func anotherChatServerIsAskedAsBefore() async throws {
        ScriptedAnswers.start([(200, Self.answer)])
        let chat = OpenAIChatClient(apiKey: "k", baseURL: "https://llm.example.com/v1")
        _ = try await chat.complete(messages: message, model: "gpt-4o-mini", temperature: 0)
        #expect(try json(0)["model"] as? String == "gpt-4o-mini")
        #expect(try json(0)["temperature"] as? Double == 0)
        #expect(try json(0)["reasoning_effort"] == nil)
    }

    // MARK: - Other providers

    @Test(arguments: ["": "voxtral-small-transcribe-3", "voxtral-small": "voxtral-small-transcribe-3", "voxtral-mini": "voxtral-mini-transcribe-3"])
    func mistralIsAskedForATranscriptionModel(_ saved: String, _ asked: String) async throws {
        ScriptedAnswers.start([(200, Self.hello)])
        _ = try await MistralProvider(apiKey: "k", model: saved, language: "pl").transcribe(clip)
        #expect(Self.field("model", in: ScriptedAnswers.bodies[0]) == asked)
    }

    @Test(arguments: ["universal-2": ["universal-2"], "universal-1": ["universal-2"], "assemblyai-stt-3-7": ["assemblyai-stt-3-7", "universal-2"]])
    func assemblyAIGetsTheFieldItReads(_ saved: String, _ asked: [String]) async throws {
        ScriptedAnswers.start([(200, #"{"upload_url":"https://cdn.example.com/a"}"#), (500, "{}")])
        _ = try? await AssemblyAIProvider(apiKey: "k", model: saved, language: "auto").transcribe(clip)
        #expect(try json(1)["speech_models"] as? [String] == asked)
        #expect(try json(1)["speech_model"] == nil)
    }

    @Test func groqIsNotAskedForAModelThatIsGone() async throws {
        ScriptedAnswers.start([(200, Self.hello)])
        _ = try await GroqProvider(apiKey: "k", model: "distil-whisper", language: "auto").transcribe(clip)
        #expect(Self.field("model", in: ScriptedAnswers.bodies[0]) == "whisper-large-v3-turbo")
    }
}

/// Gives the answers in their order and keeps what was sent.
final class ScriptedAnswers: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var answers: [(Int, String)] = []
    nonisolated(unsafe) private static var sent: [String] = []
    static func start(_ answers: [(Int, String)]) {
        AppEngine.URLSession.stub = ScriptedAnswers.self
        lock.withLock { Self.answers = answers; sent = [] }
    }
    static var bodies: [String] { lock.withLock { sent } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let body = request.httpBody ?? request.httpBodyStream.map(Self.read) ?? Data()
        let (status, text) = Self.lock.withLock {
            Self.sent.append(String(decoding: body, as: UTF8.self))
            return Self.answers.isEmpty ? (500, "{}") : Self.answers.removeFirst()
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(text.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}

    private static func read(_ stream: InputStream) -> Data {
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 65536)
        while case let n = stream.read(&buffer, maxLength: buffer.count), n > 0 { data.append(contentsOf: buffer[0..<n]) }
        return data
    }
}
