import Foundation
import Glibc
import Security
import Testing
import WhisperioKit
@testable import AppEngine

/// The user's own server: what the app sends there, and what never goes anywhere else. In the same
/// suite as the other recipient tests, because all of them share the saved settings and the network.
extension AudioRecipientTests {
    private static let saved = "whisperio.settings.v1"
    private static let secret = "key-of-my-server"

    /// The app as it starts with these saved settings. Nil removes a field, as in an older version.
    private func launch(_ fields: [String: Any?]) throws -> SettingsStore {
        let blob = try JSONEncoder().encode(WhisperioSettings())
        var json = try #require(try JSONSerialization.jsonObject(with: blob) as? [String: Any])
        for (name, value) in fields { json[name] = value }
        UserDefaults.standard.set(try JSONSerialization.data(withJSONObject: json), forKey: Self.saved)
        return SettingsStore()
    }

    private static func order(_ ids: [ProviderID]) -> [[String: String]] {
        ids.map { ["id": UUID().uuidString, "provider": $0.rawValue, "model": ""] }
    }

    // MARK: - Consent

    /// Until this version the server was passed over without the cloud consent. After the update
    /// nothing may go there before the app has said so.
    @Test(arguments: [true, false])
    func afterTheUpdateNothingGoesToTheServerBeforeTheUserIsTold(_ fallback: Bool) async throws {
        let order: [ProviderID] = fallback ? [.onDevice, .selfHosted, .groq] : [.selfHosted]
        let s = try launch(["modelOrder": Self.order(order), "selfHostedURL": "https://stt.example.com/v1",
                            "fallbackEnabled": fallback, "ownServerNoticePending": nil])
        s.settings.groqKey = "k"
        RecordingHosts.start()
        _ = await s.makeChain().transcribe(clip)
        #expect(RecordingHosts.seen.isEmpty)
        // The screens say the same, and the notice names the server.
        #expect(s.dictationLabel == "Apple Speech · on-device")
        #expect(s.dictationPrivacy == .onDevice)
        #expect(s.settings.ownServerNoticeDue)
        #expect(s.settings.ownServerNotice.contains("stt.example.com"))
        // It is asked again after a restart, until there is an answer.
        #expect(SettingsStore().settings.ownServerNoticeDue)

        s.settings.answerOwnServerNotice(use: true)
        _ = await s.makeChain().transcribe(clip)
        #expect(Set(RecordingHosts.seen) == ["stt.example.com"])
        #expect(!SettingsStore().settings.ownServerNoticeDue)
    }

    @Test func aNoToTheNoticeKeepsTheServerOut() async throws {
        let s = try launch(["modelOrder": Self.order([.selfHosted, .groq]), "selfHostedURL": "https://stt.example.com/v1",
                            "ownServerNoticePending": nil])
        s.settings.groqKey = "k"
        s.settings.answerOwnServerNotice(use: false)
        s.settings.cloudConsentGranted = true   // a later yes to the cloud must not bring in Groq either
        RecordingHosts.start()
        _ = await s.makeChain().transcribe(clip)
        #expect(RecordingHosts.seen.isEmpty)
        #expect(s.settings.primaryProvider == .onDevice)
        #expect(s.settings.selfHostedURL == "https://stt.example.com/v1")
        #expect(!s.settings.ownServerNoticeDue)
    }

    /// Nobody is asked about something that did not change for them.
    @Test func theNoticeIsOnlyForThoseWhoseServerWasPassedOver() throws {
        let server: [String: Any?] = ["modelOrder": Self.order([.selfHosted]), "selfHostedURL": "https://stt.example.com/v1",
                                      "ownServerNoticePending": nil]
        func due(_ change: [String: Any?]) throws -> Bool {
            try launch(server.merging(change) { $1 }).settings.ownServerNoticeDue
        }
        #expect(try due([:]))
        #expect(try !due(["cloudConsentGranted": true]))                                // it was used before
        #expect(try !due(["selfHostedURL": ""]))
        #expect(try !due(["selfHostedURL": "http://stt.example.com"]))                  // never accepted
        #expect(try !due(["modelOrder": Self.order([.onDevice, .selfHosted])]))         // fallback is off
        #expect(try !due(["ownServerNoticePending": false]))                            // this version
    }

    @Test func connectingTheOwnServerIsNotAConsentToTheCloud() async throws {
        let s = try launch([:])
        _ = await s.connectProvider(.selfHosted, key: "https://stt.example.com/v1")
        #expect(s.settings.primaryProvider == .selfHosted)
        #expect(!s.settings.cloudConsentGranted)
    }

    // MARK: - The key and the audio stay with the address

    @Test(arguments: [301, 302, 303, 307, 308])
    func aRedirectDoesNotCarryTheKeyOrTheAudioAway(_ status: Int) async throws {
        AppEngine.URLSession.stub = nil
        let other = try Listener()
        let home = try Listener(status: status, location: "http://localhost:\(other.port)/v1/audio/transcriptions")
        for id in [ProviderID.selfHosted, .openAI] {
            let s = try launch([:])
            s.settings = WhisperioSettings(
                modelOrder: [ProviderSlot(provider: id)], openAIKey: Self.secret, openAIBaseURL: "http://127.0.0.1:\(home.port)/v1",
                selfHostedURL: "http://127.0.0.1:\(home.port)/v1", selfHostedKey: Self.secret, cloudConsentGranted: id == .openAI)
            guard case .failure = await s.makeChain().transcribe(clip) else { Issue.record("\(id) followed it"); continue }
        }
        let chat = OpenAIChatClient(apiKey: Self.secret, baseURL: "http://127.0.0.1:\(home.port)/v1")
        _ = try? await chat.complete(messages: [ChatMessage(role: "user", content: "text")], model: "m", temperature: 0)
        #expect(home.received.filter { $0.contains(Self.secret) }.count == 3)
        #expect(other.received.isEmpty)
    }

    @Test func aRedirectWithinTheSameServerIsFollowed() async throws {
        AppEngine.URLSession.stub = nil
        let home = try Listener(status: 307, location: "/v1/audio/transcriptions/", once: true)
        let s = try launch([:])
        s.settings = WhisperioSettings(modelOrder: [ProviderSlot(provider: .selfHosted)],
                                       selfHostedURL: "http://127.0.0.1:\(home.port)/v1")
        guard case .success(let t) = await s.makeChain().transcribe(clip) else { Issue.record("not followed"); return }
        #expect(t.text == "hello")
    }

    /// The key is in the Keychain and the address is not, so a save is two writes.
    @Test func anAppKilledWhileSavingNeverPairsTheKeyWithAnotherServer() throws {
        let s = try launch([:])
        s.settings = WhisperioSettings(selfHostedURL: "http://a.local/v1", selfHostedKey: "old")
        s.settings.selfHostedURL = "http://b.local/v1"
        var killed: Data?
        KeychainStub.onAdd = { killed = UserDefaults.standard.data(forKey: Self.saved) }
        s.settings.selfHostedKeyForServer = Self.secret
        KeychainStub.onAdd = nil
        // The new key is saved, what belongs to it is not.
        UserDefaults.standard.set(killed, forKey: Self.saved)
        let next = SettingsStore()
        for address in ["http://b.local/v1", "http://a.local/v1"] {
            next.settings.selfHostedURL = address
            let key = next.settings.selfHostedKeyForServer
            #expect(key.isEmpty || address.contains("b.local"), "\(address) gets \(key)")
        }
    }

    @Test func aKeyThatCouldNotBeSavedLeavesNoOldOneForTheNewServer() throws {
        let s = try launch([:])
        s.settings = WhisperioSettings(selfHostedURL: "http://a.local/v1", selfHostedKey: "old")
        s.settings.selfHostedURL = "http://b.local/v1"
        KeychainStub.refuseWrites = true
        s.settings.selfHostedKeyForServer = Self.secret
        KeychainStub.refuseWrites = false
        #expect(s.settings.selfHostedKeyForServer == Self.secret)
        #expect(SettingsStore().settings.selfHostedKeyForServer.isEmpty)
    }

    // MARK: - A phone that is locked while the app starts

    @Test func aKeyThatCouldNotBeReadIsNotDeletedByAnotherSetting() throws {
        let first = try launch([:])
        first.settings = WhisperioSettings(openAIKey: "sk", groqKey: "gsk")
        KeychainStub.refuseReads = true
        defer { KeychainStub.refuseReads = false }
        let s = SettingsStore()
        #expect(s.settings.groqKey.isEmpty)
        #expect(s.unreadableSecrets.contains(.groqKey))
        KeychainStub.refuseReads = false
        KeychainStub.writes = 0
        s.settings.language = "pl"
        #expect(KeychainStub.writes == 0)
        #expect(SettingsStore().settings.groqKey == "gsk")

        s.readMissedSecrets()
        #expect(s.settings.groqKey == "gsk")
        #expect(s.settings.openAIKey == "sk")
        #expect(s.settings.language == "pl")
        #expect(s.unreadableSecrets.isEmpty)
        s.settings.groqKey = ""   // now it is the user who removes it
        #expect(SettingsStore().settings.groqKey.isEmpty)
    }

    @Test func aKeyTypedInTheMeantimeStays() throws {
        try launch([:]).settings = WhisperioSettings(groqKey: "old")
        KeychainStub.refuseReads = true
        defer { KeychainStub.refuseReads = false }
        let s = SettingsStore()
        s.settings.groqKey = "new"
        KeychainStub.refuseReads = false
        s.readMissedSecrets()
        #expect(s.settings.groqKey == "new")
        #expect(SettingsStore().settings.groqKey == "new")
    }

    @Test func aKeyThatWasNotReadDoesNotGoToAServerEnteredInTheMeantime() throws {
        try launch([:]).settings = WhisperioSettings(selfHostedURL: "http://a.local/v1", selfHostedKey: Self.secret)
        KeychainStub.refuseReads = true
        defer { KeychainStub.refuseReads = false }
        let s = SettingsStore()
        s.settings.selfHostedURL = "http://b.local/v1"
        s.settings.selfHostedKeyForServer = ""
        KeychainStub.refuseReads = false
        #expect(SettingsStore().settings.selfHostedKeyForServer.isEmpty)
        s.readMissedSecrets()
        #expect(s.settings.selfHostedKeyForServer.isEmpty)
    }

    @Test func anOldPlaintextKeyStaysUntilTheKeychainHasIt() throws {
        try launch([:]).settings = WhisperioSettings()
        KeychainStub.refuseWrites = true
        let s = try launch(["groqKey": "legacy"])
        KeychainStub.refuseWrites = false
        #expect(s.settings.groqKey == "legacy")
        #expect(SettingsStore().settings.groqKey == "legacy")
        let blob = String(decoding: UserDefaults.standard.data(forKey: Self.saved) ?? Data(), as: UTF8.self)
        #expect(!blob.contains("legacy"))
    }

    @Test func aKeyThatCannotBeReplacedIsNotLost() throws {
        let s = try launch([:])
        s.settings = WhisperioSettings(groqKey: "old")
        KeychainStub.refuseWrites = true
        s.settings.groqKey = "new"
        KeychainStub.refuseWrites = false
        #expect(SettingsStore().settings.groqKey == "old")
        s.settings.language = "pl"   // the next save tries again
        #expect(SettingsStore().settings.groqKey == "new")
    }

    @Test func theOpenAIKeyIsNotSentToANewAddress() async throws {
        let s = try launch([:])
        s.settings = WhisperioSettings(modelOrder: [ProviderSlot(provider: .openAI)], openAIKey: Self.secret, cloudConsentGranted: true)
        s.settings.openAIBaseURL = "https://proxy.example.com/v1"
        RecordingHosts.start()
        _ = await s.makeChain().transcribe(clip)
        #expect(!s.makeChatClient().isConfigured)
        #expect(RecordingHosts.seen.isEmpty)
        #expect(SettingsStore().settings.openAIKeyForServer.isEmpty)
        s.settings.openAIKeyForServer = "other"
        _ = await s.makeChain().transcribe(clip)
        #expect(Set(RecordingHosts.seen) == ["proxy.example.com"])
        #expect(SettingsStore().settings.openAIKeyForServer == "other")
    }

    @Test func anOpenAIKeyThatCouldNotBeSavedLeavesNoOldOneForTheNewAddress() throws {
        let s = try launch([:])
        s.settings = WhisperioSettings(openAIKey: "old")
        s.settings.openAIBaseURL = "https://proxy.example.com/v1"
        KeychainStub.refuseWrites = true
        s.settings.openAIKeyForServer = Self.secret
        KeychainStub.refuseWrites = false
        #expect(SettingsStore().settings.openAIKeyForServer.isEmpty)
    }

    /// The address is saved on every keystroke.
    @Test func noAddressOnTheWayToAnotherOneGetsTheKey() throws {
        let s = try launch([:])
        s.settings = WhisperioSettings(selfHostedURL: "https://stt.example.com/v1", selfHostedKey: Self.secret)
        var typed = "https://stt.example.com/v1"
        var steps: [String] = []
        while !typed.isEmpty { typed.removeLast(); steps.append(typed) }
        for c in "http://127.0.0.1@evil.example:81/v1" { typed.append(c); steps.append(typed) }
        for address in steps {
            s.settings.selfHostedURL = address
            let key = SettingsStore().settings.selfHostedKeyForServer
            #expect(key.isEmpty || URL(string: address)?.host == "stt.example.com", "\(address)")
        }
    }

    // MARK: - What the screens say

    /// The chain passes over an address it does not accept.
    @Test func aServerWithARejectedAddressIsNotNamedAsTheEngine() async {
        let s = SettingsStore()
        s.settings = WhisperioSettings(modelOrder: [.selfHosted, .groq].map { ProviderSlot(provider: $0) }, groqKey: "k",
                                       selfHostedURL: "http://stt.example.com/v1", fallbackEnabled: true, cloudConsentGranted: true)
        RecordingHosts.start()
        _ = await s.makeChain().transcribe(clip)
        #expect(RecordingHosts.seen == ["api.groq.com"])
        #expect(s.dictationLabel == "Groq · cloud")
    }

    /// The same for a Whisper model that is not downloaded.
    @Test func aWhisperModelThatIsNotDownloadedIsNotNamedAsTheEngine() async {
        let s = SettingsStore()
        s.settings = WhisperioSettings(modelOrder: [.localWhisper, .groq].map { ProviderSlot(provider: $0) }, groqKey: "k",
                                       fallbackEnabled: true, cloudConsentGranted: true)
        RecordingHosts.start()
        _ = await s.makeChain().transcribe(clip)
        #expect(RecordingHosts.seen == ["api.groq.com"])
        #expect(s.dictationLabel == "Groq · cloud")
        #expect(s.dictationPrivacyNote == "Your audio is sent to Groq.")
        #expect(s.dictationSlot.provider == .groq)
        // With fallback off nothing else is asked, and the first engine explains what is missing.
        s.settings.fallbackEnabled = false
        #expect(s.dictationLabel == "Whisper · on-device")
    }
}

/// A server on this machine that keeps what it receives.
private final class Listener: @unchecked Sendable {
    let port: UInt16
    private let socket: Int32
    private let lock = NSLock()
    private var texts: [String] = []
    var received: [String] { lock.withLock { texts } }

    init(status: Int = 200, location: String = "", once: Bool = false) throws {
        socket = Glibc.socket(AF_INET, Int32(SOCK_STREAM.rawValue), 0)
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let (fd, size) = (socket, length)
        let bound = withUnsafeMutablePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, size) == 0 && listen(fd, 8) == 0 && getsockname(fd, $0, &length) == 0 }
        }
        try #require(bound)
        port = UInt16(bigEndian: address.sin_port)
        Thread.detachNewThread { [self] in
            while case let c = accept(fd, nil, nil), c >= 0 {
                let text = Self.read(c)
                let first = lock.withLock { texts.append(text); return texts.count == 1 }
                let code = once && !first ? 200 : status
                let body = #"{"text":"hello"}"#
                let answer = "HTTP/1.1 \(code) X\r\n\(code == 200 ? "" : "Location: \(location)\r\n")Content-Type: application/json\r\n"
                    + "Connection: close\r\nContent-Length: \(body.utf8.count)\r\n\r\n\(body)"
                _ = answer.withCString { send(c, $0, strlen($0), Int32(MSG_NOSIGNAL)) }
                close(c)
            }
        }
    }

    deinit { shutdown(socket, Int32(SHUT_RDWR)); close(socket) }

    private static func read(_ c: Int32) -> String {
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 65536)
        var continued = false
        while true {
            let text = String(decoding: data, as: UTF8.self)
            if let end = text.range(of: "\r\n\r\n") {
                let head = text[..<end.lowerBound].lowercased()
                let wanted = head.components(separatedBy: "content-length: ").dropFirst().first.flatMap { Int($0.prefix { $0.isNumber }) } ?? 0
                if text[end.upperBound...].utf8.count >= wanted { return text }
                if head.contains("expect: 100-continue"), !continued {
                    continued = true
                    _ = "HTTP/1.1 100 Continue\r\n\r\n".withCString { send(c, $0, strlen($0), Int32(MSG_NOSIGNAL)) }
                }
            }
            let n = recv(c, &buffer, buffer.count, 0)
            if n <= 0 { return text }
            data.append(contentsOf: buffer[0..<n])
        }
    }
}
