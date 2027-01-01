import Foundation

/// Where the audio of a saved note went. Kept with the note as the engines that were asked, in order
/// and also when they failed: "groq,device". Nil means nobody wrote it down, and then nothing may
/// claim that the audio stayed on the device.
public struct AudioTrail: Sendable, Equatable {
    public static let device = "device"
    /// Apple Speech with its online mode on. iOS does not tell whether it went to Apple.
    public static let appleOnline = "apple-online"
    /// The OpenAI engine with the address of somebody else.
    public static let otherOpenAI = "openai-other-address"

    public let places: [String]

    public init(_ raw: String?) {
        places = (raw ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    /// Nil when unknown.
    public var raw: String? { places.isEmpty ? nil : places.joined(separator: ",") }

    public func adding(_ other: AudioTrail) -> AudioTrail {
        AudioTrail((places + other.places.filter { !places.contains($0) }).joined(separator: ","))
    }

    /// For a note that exists already. An unknown trail takes only places outside the device: they
    /// are certain, while "device" alone would claim that the audio never left.
    public func extended(with other: AudioTrail) -> AudioTrail {
        guard places.isEmpty else { return adding(other) }
        return AudioTrail(other.places.filter { $0 != Self.device }.joined(separator: ","))
    }

    /// Nil when unknown. A place this version does not know counts as the cloud.
    public var privacy: AudioPrivacy? {
        let away = places.filter { $0 != Self.device }
        if places.isEmpty { return nil }
        if away.isEmpty { return .onDevice }
        if away.allSatisfy({ $0 == ProviderID.selfHosted.rawValue }) { return .ownServer }
        return away.allSatisfy { $0 == Self.appleOnline } ? .mayLeave : .cloud
    }

    public var title: String {
        switch privacy {
        case nil: return "Not known"
        case .mayLeave: return "May have gone online"
        case let known?: return known.title
        }
    }

    /// One sentence for the note, with names.
    public var note: String {
        switch privacy {
        case nil: return "It is not known where the audio of this note went."
        case .onDevice: return "The audio of this note stayed on your device."
        case .mayLeave: return "The audio of this note may have been sent to Apple."
        default:
            let sent = places.filter { $0 != Self.device && $0 != Self.appleOnline }.map(Self.name)
            return "The audio of this note was sent to \(WhisperioSettings.list(sent))" +
                (places.contains(Self.appleOnline) ? ", and may have been sent to Apple." : ".")
        }
    }

    private static func name(_ place: String) -> String {
        if place == otherOpenAI { return "the server set as the OpenAI address" }
        guard let id = ProviderID(rawValue: place) else { return "a cloud engine" }
        return id == .selfHosted ? "your server" : id.displayName
    }
}

extension WhisperioSettings {
    /// The trail of audio that is given to these engines.
    public func audioTrail(asking ids: [ProviderID]) -> AudioTrail {
        ids.map { id -> AudioTrail in
            switch audioPrivacy(of: id) {
            case .onDevice: return AudioTrail(AudioTrail.device)
            case .mayLeave: return AudioTrail(AudioTrail.appleOnline)
            case .ownServer: return AudioTrail(id.rawValue)
            case .cloud:
                return AudioTrail(id == .openAI && !sendsOpenAIToOpenAI ? AudioTrail.otherOpenAI : id.rawValue)
            }
        }.reduce(AudioTrail(nil)) { $0.adding($1) }
    }
}

extension Recording {
    /// Where the audio went. An engine outside the device is a fact even when nobody wrote a trail
    /// (older notes), or when an older version of the app on another device transcribed it again.
    public var audioTrail: AudioTrail {
        let known = AudioTrail(audioWentTo)
        guard let provider, provider != .onDevice, provider != .localWhisper else { return known }
        if known.places.contains(provider.rawValue) { return known }
        if provider == .openAI, known.places.contains(AudioTrail.otherOpenAI) { return known }
        return known.adding(AudioTrail(provider.rawValue))
    }
}
