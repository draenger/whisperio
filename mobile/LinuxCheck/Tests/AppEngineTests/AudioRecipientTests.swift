import Foundation
import Testing
import WhisperioKit
@testable import AppEngine

/// Who gets the audio. These run the app's own SettingsStore and cloud engines; a URLProtocol
/// answers every request with an error and writes down which host was asked.
@MainActor @Suite(.serialized) struct AudioRecipientTests {
    private let clip = AudioClip(data: Data("audio".utf8), filename: "a.m4a", duration: 1)

    private nonisolated static let hosts: [ProviderID: String] = [
        .openAI: "api.openai.com", .elevenLabs: "api.elevenlabs.io", .groq: "api.groq.com",
        .deepgram: "api.deepgram.com", .assemblyAI: "api.assemblyai.com",
        .mistral: "api.mistral.ai", .replicate: "api.replicate.com", .selfHosted: "stt.example.com",
    ]
    private static func hosts(_ ids: [ProviderID]) -> [String] { ids.compactMap { hosts[$0] } }

    /// Every engine has a key, so only the model order and the switches decide.
    private func store(_ order: [ProviderID], fallback: Bool, consent: Bool = true) -> SettingsStore {
        let s = SettingsStore()
        s.settings = WhisperioSettings(
            modelOrder: order.map { ProviderSlot(provider: $0) },
            openAIKey: "k", elevenLabsKey: "k", groqKey: "k", deepgramKey: "k", assemblyAIKey: "k",
            mistralKey: "k", replicateKey: "k", selfHostedURL: "https://stt.example.com/v1",
            fallbackEnabled: fallback, cloudConsentGranted: consent)
        RecordingHosts.start()
        return s
    }

    // New note, keyboard, Siri and Shortcuts, widget, Watch, journal and scratchpad all use makeChain().

    @Test(arguments: Array(hosts.keys))
    func dictationWithoutFallbackGoesOnlyToTheFirstEngine(_ first: ProviderID) async {
        let others = ProviderID.allCases.filter { $0 != first }
        _ = await store([first] + others, fallback: false).makeChain().transcribe(clip)
        #expect(Set(RecordingHosts.seen) == Set(Self.hosts([first])))
    }

    @Test func dictationWithFallbackFollowsTheModelOrder() async {
        _ = await store([.groq, .onDevice, .deepgram], fallback: true).makeChain().transcribe(clip)
        #expect(RecordingHosts.seen == Self.hosts([.groq, .deepgram]))
    }

    @Test func nothingLeavesThePhoneWithoutConsent() async {
        let s = store([.groq, .deepgram, .openAI], fallback: true, consent: false)
        _ = await s.makeChain().transcribe(clip)
        #expect(s.makeConversationTranscriber() == nil)
        for id in Self.hosts.keys where id != .selfHosted {
            #expect(s.makeSingleEngineChain(id) == nil)
            #expect(s.makeDiarizingProvider(id) == nil)
        }
        #expect(RecordingHosts.seen.isEmpty)
    }

    // The user typed in the address of their own server; the consent is about other companies.
    @Test func theOwnServerIsAskedWithoutTheCloudConsent() async {
        let s = store([.selfHosted, .groq, .deepgram], fallback: true, consent: false)
        _ = await s.makeChain().transcribe(clip)
        #expect(Set(RecordingHosts.seen) == Set(Self.hosts([.selfHosted])))
        #expect(s.isEngineReady(.selfHosted) && !s.isEngineReady(.groq))
        #expect(s.makeSingleEngineChain(.selfHosted) != nil)
    }

    /// The badges say "on-device" exactly when no request leaves, whatever the order and switches.
    @Test(arguments: [true, false], [true, false])
    func whatTheScreensSayIsWhereTheAudioGoes(_ fallback: Bool, _ consent: Bool) async {
        for first in ProviderID.allCases where first != .localWhisper {
            for second in ProviderID.allCases where second != first && second != .localWhisper {
                let s = store([first, second], fallback: fallback, consent: consent)
                _ = await s.makeChain().transcribe(clip)
                let asked = Set(RecordingHosts.seen)
                #expect((s.settings.dictationPrivacy == .onDevice) == asked.isEmpty, "\(first), \(second)")
                #expect(asked == Set(Self.hosts(s.settings.dictationEngines)), "\(first), \(second)")
            }
        }
    }

    // "Retranscribe" goes to the engine picked in the menu, whatever the order says.

    @Test(arguments: Array(hosts.keys))
    func retranscribeGoesOnlyToThePickedEngine(_ id: ProviderID) async {
        let s = store([.onDevice], fallback: true)
        _ = await s.makeSingleEngineChain(id)?.transcribe(clip)
        #expect(Set(RecordingHosts.seen) == Set(Self.hosts([id])))
    }

    @Test(arguments: WhisperioSettings.diarizingProviders)
    func retranscribeWithSpeakersGoesOnlyToThePickedEngine(_ id: ProviderID) async throws {
        let engine = try #require(store([.onDevice], fallback: true).makeDiarizingProvider(id))
        _ = try? await engine.transcribeDiarized(clip)
        #expect(Set(RecordingHosts.seen) == Set(Self.hosts([id])))
    }

    // Conversations.

    @Test func conversationGoesToTheEngineNamedInTheConsentSheet() async throws {
        for order in [[ProviderID.deepgram, .openAI], [.openAI, .deepgram], [.assemblyAI], [.elevenLabs, .groq]] {
            let s = store(order, fallback: false)
            let named = s.conversationEngineHint
            let engine = try #require(s.makeConversationTranscriber())
            _ = try? await engine.transcribeDiarized(clip)
            #expect(Set(RecordingHosts.seen) == Set(Self.hosts([named])))
        }
    }

    @Test func conversationNeverGoesToAnEngineOutsideTheOrder() {
        #expect(store([.onDevice, .groq], fallback: true).makeConversationTranscriber() == nil)
    }

    @Test func conversationWithoutFallbackDoesNotSkipTheFirstEngineSilently() {
        #expect(store([.onDevice, .deepgram], fallback: false).makeConversationTranscriber() == nil)
        #expect(store([.groq, .openAI], fallback: false).makeConversationTranscriber() == nil)
        #expect(store([.onDevice, .deepgram], fallback: true).makeConversationTranscriber()?.id == .deepgram)
    }

    @Test func conversationGoesOnlyToTheEngineTheUserAgreedTo() async throws {
        let s = store([.onDevice, .deepgram, .openAI], fallback: false)
        #expect(s.makeConversationTranscriber(agreedTo: .openAI) == nil)
        let engine = try #require(s.makeConversationTranscriber(agreedTo: .deepgram))
        _ = try? await engine.transcribeDiarized(clip)
        #expect(Set(RecordingHosts.seen) == Set(Self.hosts([.deepgram])))
        s.settings.cloudConsentGranted = false
        #expect(s.makeConversationTranscriber(agreedTo: .deepgram) == nil)
    }
}

/// Answers every request with HTTP 500 and keeps the hosts. Set before the app's
/// sessions are first used; the container has no network either.
private final class RecordingHosts: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var hosts: [String] = []
    static func start() {
        AppEngine.URLSession.stub = RecordingHosts.self
        lock.withLock { hosts = [] }
    }
    static var seen: [String] { lock.withLock { hosts } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.lock.withLock { Self.hosts.append(request.url?.host ?? "?") }
        let response = HTTPURLResponse(url: request.url!, statusCode: 500, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
