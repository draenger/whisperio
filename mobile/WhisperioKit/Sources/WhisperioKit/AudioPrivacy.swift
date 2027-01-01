import Foundation

/// Where the audio of a dictation may go. The one source for every badge and sentence about it.
public enum AudioPrivacy: String, Sendable, Equatable {
    case onDevice
    /// Usually stays here, but may be sent: Apple online speech, or a cloud engine as a fallback.
    case mayLeave
    case cloud
    case ownServer

    public var title: String {
        switch self {
        case .onDevice: return "On-device"
        case .mayLeave: return "May go online"
        case .cloud: return "Cloud"
        case .ownServer: return "Your server"
        }
    }

    public var label: String { title.lowercased() }
}

extension WhisperioSettings {
    /// Engines of other companies need the user's consent. The user's own server does not: its
    /// address is there only because the user typed it in.
    public func needsCloudConsent(_ id: ProviderID) -> Bool { isCloud(id) && id != .selfHosted }

    /// Whether the key or the address this engine needs is filled in.
    public func hasSetup(_ id: ProviderID) -> Bool {
        let value: String
        switch id {
        case .onDevice, .localWhisper: return true
        case .openAI: value = openAIKeyForServer
        case .elevenLabs: value = elevenLabsKey
        case .groq: value = groqKey
        case .deepgram: value = deepgramKey
        case .assemblyAI: value = assemblyAIKey
        case .mistral: value = mistralKey
        case .replicate: value = replicateKey
        case .selfHosted: value = BaseURLPolicy.server(of: selfHostedURL)   // empty for a rejected address
        }
        return !value.trimmingCharacters(in: .whitespaces).isEmpty
    }

    /// The slots a dictation may use, in order: the first one, and the rest only with fallback on.
    /// Without consent the cloud engines are left out, and so is the own server while its notice is
    /// pending; Apple Speech steps in when nothing remains.
    public var dictationSlots: [ProviderSlot] {
        var slots = fallbackEnabled ? modelOrder : Array(modelOrder.prefix(1))
        slots.removeAll {
            needsCloudConsent($0.provider) ? !cloudConsentGranted : $0.provider == .selfHosted && ownServerNoticePending
        }
        return slots.isEmpty ? [ProviderSlot(provider: .onDevice)] : slots
    }

    /// The engines that would really be asked. The chain skips those without a key.
    public var dictationEngines: [ProviderID] {
        let ids = dictationSlots.map(\.provider)
        let ready = ids.filter(hasSetup)
        return ready.isEmpty ? Array(ids.prefix(1)) : ready
    }

    public func audioPrivacy(of id: ProviderID) -> AudioPrivacy {
        switch id {
        case .onDevice: return appleAllowOnline ? .mayLeave : .onDevice
        case .localWhisper: return .onDevice
        case .selfHosted: return .ownServer
        default: return .cloud
        }
    }

    /// For the next dictation, with its fallbacks.
    public var dictationPrivacy: AudioPrivacy {
        let places = dictationEngines.map(audioPrivacy(of:))
        let first = places.first ?? .onDevice
        let elsewhere = places.contains { $0 != .onDevice && $0 != first }
        switch first {
        case .onDevice: return elsewhere ? .mayLeave : .onDevice
        case .ownServer: return elsewhere ? .cloud : .ownServer
        case .mayLeave, .cloud: return first
        }
    }

    /// "Groq · cloud": the engine that will be asked first, and where the audio may go.
    public var dictationLabel: String {
        let id = dictationEngines.first ?? .onDevice
        let place = audioPrivacy(of: id)
        return "\(shortName(id)) · \((place == .onDevice ? dictationPrivacy : place).label)"
    }

    /// One sentence that names everybody who may get the audio of a dictation.
    public var dictationPrivacyNote: String {
        let names = unique(dictationEngines.filter { audioPrivacy(of: $0) != .onDevice }.map(recipientName))
        if names.isEmpty { return "Your audio stays on this device." }
        let certain = names.count == 1 && (dictationPrivacy == .cloud || dictationPrivacy == .ownServer)
        return "Your audio \(certain ? "is" : "can be") sent to \(Self.list(names))."
    }

    /// Everybody the consent to cloud transcription stands for right now: `asking`, and every other
    /// cloud engine with a saved key.
    public func consentRecipients(asking: ProviderID? = nil) -> [String] {
        let others = ProviderID.allCases.filter { needsCloudConsent($0) && hasSetup($0) && $0 != asking }
        return unique(((asking.map { [$0] } ?? []) + others).map(recipientName))
    }

    /// The text of the consent sheet.
    public func consentText(asking id: ProviderID) -> String {
        "With your consent, your audio leaves this device and is sent to " +
        "\(Self.list(consentRecipients(asking: id))) to be transcribed. Text leaves it too when you use a cloud " +
        "model for rewrites or summaries. Each provider handles it under its own terms and privacy policy. The consent is " +
        "for all cloud engines: it also covers any other one you add a key for later."
    }

    /// "A", "A and B", "A, B and C".
    public static func list(_ names: [String]) -> String {
        guard let last = names.last, names.count > 1 else { return names.first ?? "" }
        return names.dropLast().joined(separator: ", ") + " and " + last
    }

    private func shortName(_ id: ProviderID) -> String {
        id == .localWhisper ? "Whisper" : id == .onDevice ? "Apple Speech" : id.displayName
    }

    /// Who gets the audio. OpenAI with another address is that server, not OpenAI.
    private func recipientName(_ id: ProviderID) -> String {
        switch id {
        case .onDevice: return "Apple"
        case .selfHosted: return "your server"
        case .openAI:
            guard let host = otherOpenAIHost else { break }
            return host
        default: break
        }
        return id.displayName
    }

    var sendsOpenAIToOpenAI: Bool { otherOpenAIHost == nil }

    /// The host in the OpenAI address when it is somebody else's.
    private var otherOpenAIHost: String? {
        guard !openAIBaseURL.trimmingCharacters(in: .whitespaces).isEmpty,
              case .success(let url) = BaseURLPolicy.validate(openAIBaseURL, assumeHTTPForBareHost: false),
              !BaseURLPolicy.isOfficialHost(provider: .openAI, url: url) else { return nil }
        return url.host
    }

    private func unique(_ names: [String]) -> [String] {
        names.reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
    }
}
