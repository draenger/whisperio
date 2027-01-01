import Foundation
import Combine
import WhisperioKit
#if canImport(UIKit)
import UIKit
#endif

// Persisted user settings (provider chain + keys), mirroring the desktop settings.
// Stored in UserDefaults as JSON so it survives relaunches.
@MainActor
final class SettingsStore: ObservableObject {
    @Published var settings: WhisperioSettings { didSet { save() } }
    @Published var didCompleteSetup: Bool {
        didSet { UserDefaults.standard.set(didCompleteSetup, forKey: Self.setupKey) }
    }

    private static let key = "whisperio.settings.v1"
    private static let setupKey = "whisperio.setupDone.v1"

    init() {
        let d = UserDefaults.standard
        var loaded = WhisperioSettings()
        if let data = d.data(forKey: Self.key),
           let s = try? JSONDecoder().decode(WhisperioSettings.self, from: data) {
            loaded = s
        }
        didCompleteSetup = d.bool(forKey: Self.setupKey)

        // R1: one-shot repair for the build-62 onboarding regression (see
        // migrateBuild62PolishSeedRegression below for the full story).
        Self.migrateBuild62PolishSeedRegression(&loaded)

        // API secrets live in the Keychain, not in the UserDefaults blob. Prefer the Keychain
        // copy; a secret the Keychain does not have keeps the legacy plaintext value a pre-Keychain
        // build left in the blob, so nothing is lost across the upgrade. `WhisperioSettings.secretFields`
        // is the single list of secrets (openAI, elevenLabs, groq, deepgram, assemblyAI, mistral,
        // replicate, selfHosted, githubToken) — adding a key there is enough.
        let legacyPlaintext = loaded.plaintextSecretLabels
        var unreadable: Set<Keychain.Item> = [], stored: [Keychain.Item: String] = [:], old: [Keychain.Item: String] = [:]
        for field in WhisperioSettings.secretFields {
            let plain = loaded[keyPath: field.path]
            if !plain.isEmpty { old[field.item] = plain }
            switch Keychain.read(field.item) {
            case .value(let secret):
                loaded[keyPath: field.path] = secret
                stored[field.item] = secret
                old[field.item] = nil
            case .absent: break
            case .unreadable: unreadable.insert(field.item)
            }
        }
        unreadableSecrets = unreadable
        savedSecrets = stored
        plaintext = old
        settings = loaded
        savedServerKeys = Self.serverKeys(of: loaded)
        // The keyboard shows it before anything is saved, for example right after an update.
        SharedStore.setAudioPrivacy(dictationPrivacy)

        // Migrate + scrub: if the persisted blob carried a plaintext secret, move it into the
        // Keychain and rewrite the blob without it. (Property observers don't fire in init,
        // so call save() explicitly.)
        if !legacyPlaintext.isEmpty {
            save()
        }
        #if canImport(UIKit) && os(iOS)
        // Started while the phone was locked, for example by the watch.
        if !unreadable.isEmpty {
            NotificationCenter.default.addObserver(forName: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.readMissedSecrets() }
            }
        }
        #endif
    }

    /// Secrets the Keychain did not give. The settings show them as empty, which does not mean "removed".
    @Published private(set) var unreadableSecrets: Set<Keychain.Item>
    /// As the Keychain has them, as far as it is known. Only what differs is written.
    private var savedSecrets: [Keychain.Item: String]
    /// Left by an old version in the saved settings. Each stays there until the Keychain has it.
    private var plaintext: [Keychain.Item: String]

    /// Tries again to read what could not be read at the start.
    func readMissedSecrets() {
        guard !unreadableSecrets.isEmpty else { return }
        var next = settings
        var read: [Keychain.Item] = []
        for field in WhisperioSettings.secretFields where unreadableSecrets.contains(field.item) {
            let item = field.item, stored = Keychain.read(item)
            if stored == .unreadable { continue }
            unreadableSecrets.remove(item)
            guard case .value(let secret) = stored else { continue }
            savedSecrets[item] = secret
            // A key typed in the meantime is newer.
            guard next[keyPath: field.path].isEmpty || next[keyPath: field.path] == plaintext[item] else { continue }
            plaintext[item] = nil
            // The address was changed in the meantime: the key does not belong to the new one.
            if Self.serverKeys(of: next)[item]?.server != savedServerKeys[item]?.server { next.forgetKeyServer(of: item) }
            next[keyPath: field.path] = secret
            read.append(item)
        }
        for item in read { savedServerKeys[item] = Self.serverKeys(of: next)[item] }
        settings = next
    }

    // R1: build 62 shipped an onboarding language step that seeded its chips (and, on
    // finish, the persisted `language`) with a hardcoded ["pl", "en"] instead of reading the
    // user's real keyboards — so anyone who breezed through that step without touching it
    // got silently stuck transcribing as Polish. One-shot, narrowly scoped repair: only
    // fires when BOTH `language` and `preferredLanguages` exactly match that shipped seed,
    // AND there's no independent evidence the user actually wanted Polish — a Polish
    // keyboard installed (iOS, the same UITextInputMode source the fixed onboarding step
    // itself now reads) or Polish among the system's preferred languages (macOS, which has
    // no keyboard-extension equivalent to check). A genuine Polish speaker who happens to
    // match the seed will, by definition, also carry one of those signals and is left alone.
    private static func migrateBuild62PolishSeedRegression(_ settings: inout WhisperioSettings) {
        guard settings.language == "pl", settings.preferredLanguages == ["pl", "en"] else { return }
        let hasRealPolishSignal: Bool
        #if canImport(UIKit) && os(iOS)
        hasRealPolishSignal = UITextInputMode.activeInputModes.contains { mode in
            guard let lang = mode.primaryLanguage else { return false }
            return Locale(identifier: lang).language.languageCode?.identifier.lowercased() == "pl"
        }
        #else
        hasRealPolishSignal = Locale.preferredLanguages.contains { raw in
            Locale(identifier: raw).language.languageCode?.identifier.lowercased() == "pl"
        }
        #endif
        guard !hasRealPolishSignal else { return }
        settings.language = "auto"
        settings.preferredLanguages = []
    }

    /// The settings as the chain sees them: with fallback on, it passes over a Whisper model that is
    /// not downloaded, so the screens must not name that one.
    private var runnable: WhisperioSettings {
        let s = settings
        guard s.fallbackEnabled else { return s }
        var ready = s
        ready.modelOrder.removeAll {
            $0.provider == .localWhisper
                && !LocalWhisperModelStore.isDownloaded(LocalWhisperModel(rawValue: s.resolvedModel(for: $0)) ?? .base)
        }
        return ready.modelOrder.isEmpty ? s : ready
    }

    // What the screens say about the next dictation.
    var dictationPrivacy: AudioPrivacy { runnable.dictationPrivacy }
    var dictationLabel: String { runnable.dictationLabel }
    var dictationPrivacyNote: String { runnable.dictationPrivacyNote }
    /// The slot that will be asked first.
    var dictationSlot: ProviderSlot {
        let s = runnable
        let id = s.dictationEngines.first ?? .onDevice
        return s.dictationSlots.first { $0.provider == id } ?? ProviderSlot(provider: id)
    }

    /// A key and the only server it may go to.
    private struct ServerKey: Equatable { let key: String, server: String }

    private static func serverKeys(of s: WhisperioSettings) -> [Keychain.Item: ServerKey] {
        [.openAIKey: ServerKey(key: s.openAIKey, server: s.openAIKeyServer),
         .selfHostedKey: ServerKey(key: s.selfHostedKey, server: s.selfHostedKeyServer)]
    }

    /// As last saved.
    private var savedServerKeys: [Keychain.Item: ServerKey]

    private func save() {
        // The keyboard extension can't read the engine chain itself, so the app records for its
        // privacy chip where the audio may go (a no-op until the group container exists).
        SharedStore.setAudioPrivacy(dictationPrivacy)
        // Such a key is in the Keychain and the server it is for is not. When either changes, the saved
        // settings say "for no server" until the new key is really stored: an app killed in between, or
        // a Keychain that refuses, must not leave a key with another server.
        let keys = Self.serverKeys(of: settings)
        var notStored = Set(keys.keys.filter { keys[$0] != savedServerKeys[$0] })
        if !notStored.isEmpty { persistBlob(notStored: notStored) }
        // Secrets go to the Keychain only; everything else is persisted to UserDefaults with
        // the key fields blanked so no API secret is ever written in plaintext.
        settings.persistSecrets { value, item in
            if unreadableSecrets.contains(item) {
                // Nobody typed a new one, so the stored one stays, for the server it was for.
                if value.isEmpty || value == plaintext[item] { return }
            }
            if value != savedSecrets[item] ?? "" {
                guard Keychain.set(value, for: item) else { return }
                savedSecrets[item] = value
                unreadableSecrets.remove(item)
            }
            plaintext[item] = nil
            if notStored.remove(item) != nil { savedServerKeys[item] = keys[item] }
        }
        persistBlob(notStored: notStored)
    }

    private func persistBlob(notStored: Set<Keychain.Item>) {
        var sanitized = settings.scrubbedOfSecrets()
        for item in notStored { sanitized.forgetKeyServer(of: item) }
        for field in WhisperioSettings.secretFields where plaintext[field.item] == settings[keyPath: field.path] {
            sanitized[keyPath: field.path] = settings[keyPath: field.path]
        }
        if let data = try? JSONEncoder().encode(sanitized) {
            UserDefaults.standard.set(data, forKey: Self.key)
        }
    }

    // Build the live provider chain from the ordered model slots. Slot 0 (the primary)
    // always runs; the rest follow in order only when "Fallback engines" is on. Each slot
    // instantiates its provider with the slot's model — falling back to the per-engine
    // selected model when the slot doesn't pin one (unconfigured engines are skipped by
    // ProviderChain).
    func makeChain(onFallback: (@Sendable (ProviderID, ProviderID) -> Void)? = nil) -> ProviderChain {
        let s = settings
        // Cloud engines stay out until the user has granted explicit consent — even as a fallback.
        // The same slots decide what the screens say about the audio (`dictationPrivacy`).
        return ProviderChain(providers: s.dictationSlots.map { provider(for: $0, s) }, onFallback: onFallback)
    }

    // One-off single-engine chain for retranscribing saved audio with an explicitly chosen
    // engine. Same consent gate as makeChain(): cloud engines are refused (nil) until the
    // user has granted cloud consent.
    func makeSingleEngineChain(_ id: ProviderID) -> ProviderChain? {
        let s = settings
        if s.needsCloudConsent(id) && !s.cloudConsentGranted { return nil }
        return ProviderChain(providers: [provider(for: id, s)])
    }

    /// Whether the engine could actually run right now (consent + key for cloud ones) —
    /// drives the retranscribe menu's availability labels.
    func isEngineReady(_ id: ProviderID) -> Bool {
        let s = settings
        switch id {
        case .onDevice: return true
        case .localWhisper:
            // Real download-state gate — no key/consent to check, but a not-downloaded model
            // must fail the chain honestly rather than report a blanket "ready" like .onDevice.
            return LocalWhisperModelStore.isDownloaded(
                LocalWhisperModel(rawValue: s.localWhisperModel) ?? .base
            )
        default:
            return (s.cloudConsentGranted || !s.needsCloudConsent(id)) && s.hasSetup(id)
        }
    }

    // Engines that can diarize at all (architectural capability, independent of whether they're
    // currently configured) — the set Conversation mode's gating and the retranscribe menu's
    // "keeps speakers" labeling both key off of.
    private static let diarizingProviderIDs = WhisperioSettings.diarizingProviders

    /// Whether `id` names an engine capable of diarization at all (key/consent-independent) —
    /// drives which retranscribe options warn about losing speaker labels vs. which keep them.
    func isDiarizingEngine(_ id: ProviderID) -> Bool { Self.diarizingProviderIDs.contains(id) }

    /// Build the diarizing transcriber for Conversation mode: the first engine in the user's model
    /// order that can tell speakers apart (ElevenLabs Scribe, OpenAI while it has such a model,
    /// Deepgram Nova or AssemblyAI Universal) and has a key. An engine that is not in the order never
    /// gets the audio, even if its key is saved. With fallback off, an engine other than the first one
    /// gets it only when `agreed` names it (see `WhisperioSettings.conversationRoute`). Nil until
    /// cloud consent is granted, and when there is no such engine, so callers show why instead of
    /// sending anything.
    func makeConversationTranscriber(agreedTo agreed: ProviderID? = nil) -> (any DiarizingProvider)? {
        settings.conversationRecipient(agreedTo: agreed).flatMap(makeDiarizingProvider)
    }

    /// One-off diarizing transcriber for a specific engine the user explicitly picked (e.g. a
    /// retranscribe menu's "keeps speakers" option). Unlike makeConversationTranscriber() this
    /// never substitutes a different engine — it returns the requested one only if it's both
    /// diarization-capable and configured, so "retranscribe with X" can never silently run as Y.
    func makeDiarizingProvider(_ id: ProviderID) -> (any DiarizingProvider)? {
        let s = settings
        guard s.cloudConsentGranted, Self.diarizingProviderIDs.contains(id) else { return nil }
        guard let candidate = provider(for: id, s) as? any DiarizingProvider, candidate.isConfigured else { return nil }
        return candidate
    }

    /// The engine named in the consent sheet of Conversation mode: the one that will get the audio.
    var conversationEngineHint: ProviderID { settings.conversationConsentProvider }

    // Build the text-LLM client for rewrite (render presets) + journaling, honoring the
    // user's explicit Intelligence provider pick. `.auto` keeps the shipped resolution, now
    // with an on-device local model slotted in before the unconfigured dead end: configured
    // OpenAI stays preferred whenever it's actually keyed (an explicit pasted key is explicit
    // intent — zero behavior change for existing cloud users); when it isn't, Apple
    // Intelligence serves if its on-device model is available right now (no network call, no
    // consent gate — it never leaves the device); when that's unavailable too, a downloaded
    // local GGUF ("Intelligence") serves so a device without Apple Intelligence still gets
    // local rewrites/summaries/command-mode; only then does it settle on the honest
    // unconfigured-OpenAI path. An explicit pick pins that backend: `.openAI` always builds
    // the OpenAI client (unconfigured when consent/key is missing — callers already surface
    // that honestly); `.appleIntelligence` runs on-device when the runtime check passes;
    // `.localModel` runs the downloaded GGUF; each of the on-device picks falls back to the
    // same honest unconfigured-OpenAI path when its backend isn't ready (never crashes on an
    // older OS or a not-downloaded model, never silently substitutes the cloud the user opted
    // out of).
    func makeChatClient() -> ChatLLM {
        let s = settings
        let openAIReady = s.cloudConsentGranted && !s.openAIKeyForServer.trimmingCharacters(in: .whitespaces).isEmpty

        // Explicit local-model pick: run the on-device GGUF only when it's actually downloaded;
        // otherwise fall through to the honest unconfigured path below (never the keyed cloud the
        // user didn't pick, never a crash on a not-downloaded model).
        if s.intelligenceProvider == .localModel,
           LocalLLMModelManager.shared.isDownloaded(s.localLLMModel) {
            return LocalLLMChatClient(modelID: s.localLLMModel)
        }

        let wantsAppleIntelligence = s.intelligenceProvider == .appleIntelligence
            || (s.intelligenceProvider == .auto && !openAIReady)
        if wantsAppleIntelligence {
            #if canImport(FoundationModels)
            if #available(iOS 26.0, macOS 26.0, *), AppleIntelligenceService.isAvailable {
                return AppleIntelligenceChatClient()
            }
            #endif
        }

        // `.auto` last on-device rung, reached only when no OpenAI key is configured and Apple
        // Intelligence isn't available: a downloaded local model beats the unconfigured-OpenAI
        // dead end. (Guarded on !openAIReady so a configured key still wins first.)
        if s.intelligenceProvider == .auto, !openAIReady,
           LocalLLMModelManager.shared.isDownloaded(s.localLLMModel) {
            return LocalLLMChatClient(modelID: s.localLLMModel)
        }

        // A pinned-but-unavailable Apple Intelligence or local-model pick must stay unconfigured —
        // never silently swap to the keyed cloud client the user explicitly opted out of. Only
        // `.auto` (with a configured key) and an explicit `.openAI` pick carry the real key.
        let usesKeyedOpenAI = openAIReady
            && s.intelligenceProvider != .appleIntelligence
            && s.intelligenceProvider != .localModel
        let key = usesKeyedOpenAI ? s.openAIKeyForServer : ""
        return OpenAIChatClient(apiKey: key, baseURL: s.openAIBaseURL)
    }

    // Build the runner that applies a rewrite (render) preset to a transcript. Wraps the shared
    // chat client — so it inherits the same cloud-consent + key gate via `isConfigured` — with
    // the user's configured chat model. Callers guard on `isConfigured` and surface the consent
    // sheet / Settings rather than failing silently.
    // Display name of the engine `makeChatClient()` currently resolves to, for the AI-generated
    // notice. Nil when unknown. No persistence: reflects the current configuration.
    var chatEngineName: String? {
        let client = makeChatClient()
        #if canImport(FoundationModels)
        if #available(iOS 26.0, macOS 26.0, *), client is AppleIntelligenceChatClient {
            return "Apple Intelligence"
        }
        #endif
        if client is LocalLLMChatClient { return "on-device model" }
        if client is OpenAIChatClient { return "OpenAI" }
        return nil
    }

    func makeRewriter() -> Rewriter {
        Rewriter(client: makeChatClient(), model: settings.chatModel)
    }

    // Build the GitHub sync client from the token (Keychain-backed) + repo config. Returns nil when
    // the token, owner, or repo is missing — so callers keep the "Sync now" action disabled and
    // never fire an unconfigured request. Mirrors the house HTTP style: the client owns a dedicated
    // ephemeral URLSession with real timeouts + Bearer auth (see `GitHubURLSessionTransport`).
    func makeGitHubSync() -> GitHubClient? {
        let s = settings
        let token = s.githubToken.trimmingCharacters(in: .whitespaces)
        let owner = s.githubOwner.trimmingCharacters(in: .whitespaces)
        let repo = s.githubRepo.trimmingCharacters(in: .whitespaces)
        guard !token.isEmpty, !owner.isEmpty, !repo.isEmpty else { return nil }
        let branch = s.githubBranch.trimmingCharacters(in: .whitespaces)
        return GitHubClient(owner: owner, repo: repo,
                            branch: branch.isEmpty ? "main" : branch,
                            transport: GitHubURLSessionTransport(token: token))
    }

    // A single-engine build (retranscribe menu, single-engine chains) runs with the
    // engine's per-engine selected model — same as a modelless slot.
    private func provider(for id: ProviderID, _ s: WhisperioSettings) -> any TranscriptionProvider {
        provider(for: ProviderSlot(provider: id), s)
    }

    // Instantiate a slot's provider honoring the slot's model: the slot's pinned model wins;
    // an empty one resolves to the per-engine selected model (see resolvedModel(for:)).
    private func provider(for slot: ProviderSlot, _ s: WhisperioSettings) -> any TranscriptionProvider {
        let model = s.resolvedModel(for: slot)
        switch slot.provider {
        case .onDevice:
            return AppleSpeechProvider(language: s.language, vocabulary: s.vocabularyTerms,
                                       requireOnDevice: !s.appleAllowOnline)
        case .localWhisper:
            return LocalWhisperProvider(modelRawValue: model)
        case .openAI:
            return OpenAIProvider(apiKey: s.openAIKeyForServer, baseURL: s.openAIBaseURL,
                                  model: model, language: s.language,
                                  prompt: s.customVocabulary)
        case .elevenLabs:
            return ElevenLabsProvider(apiKey: s.elevenLabsKey,
                                      languageCode: s.language, keyterms: s.vocabularyTerms,
                                      model: model)
        case .groq:
            return GroqProvider(apiKey: s.groqKey, model: model,
                                language: s.language, prompt: s.customVocabulary)
        case .deepgram:
            return DeepgramProvider(apiKey: s.deepgramKey, model: model,
                                    language: s.language)
        case .assemblyAI:
            return AssemblyAIProvider(apiKey: s.assemblyAIKey, model: model,
                                      language: s.language)
        case .mistral:
            return MistralProvider(apiKey: s.mistralKey, model: model,
                                   language: s.language)
        case .replicate:
            return ReplicateProvider(apiKey: s.replicateKey, model: model)
        case .selfHosted:
            return SelfHostedProvider(baseURL: s.selfHostedURL, apiKey: s.selfHostedKeyForServer,
                                      model: model, language: s.language)
        }
    }

    // Tidy a transcript when cleanup is enabled (deterministic, works on every device).
    func cleanup(_ text: String) -> String {
        settings.cleanupEnabled ? TextCleaner.tidy(text) : text
    }
}

// Real key verification before anything is persisted — used by onboarding's provider sheet.
// Unlike SettingsView's Connections rows (which treat "key text is non-empty" as "Connected"),
// this actually calls the provider's API before writing anything.
extension SettingsStore {
    /// Verify `key` against `id`'s API and, only on success, persist it as the primary provider.
    /// Nothing is written on failure — the caller surfaces the validator's error instead.
    func connectProvider(_ id: ProviderID, key: String) async -> Result<Void, ProviderKeyValidationError> {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        let result = await ProviderKeyValidator.validate(id, key: trimmed)
        guard case .success = result else { return result }

        var s = settings
        switch id {
        case .onDevice: break
        // No API key for a local model — model selection happens only via ModelsView's
        // Get/Use flow, never this onboarding key-paste path.
        case .localWhisper: break
        // OpenAI itself has just accepted this key, so it must not go to an address left in the settings.
        case .openAI:
            s.openAIBaseURL = ""
            s.openAIKeyForServer = trimmed
        case .elevenLabs: s.elevenLabsKey = trimmed
        case .groq: s.groqKey = trimmed
        case .deepgram: s.deepgramKey = trimmed
        case .assemblyAI: s.assemblyAIKey = trimmed
        case .mistral: s.mistralKey = trimmed
        case .replicate: s.replicateKey = trimmed
        // Self-hosted has no API-key concept — the pasted string here is the server URL itself
        // (ProviderKeyValidator.validate(.selfHosted, key:) checks it parses as a URL, mirroring
        // every other provider's "validate then persist" contract without inventing a fake key).
        case .selfHosted: s.selfHostedURL = trimmed
        }
        if s.needsCloudConsent(id) { s.cloudConsentGranted = true }
        s.setPrimaryProvider(id)
        settings = s
        return result
    }
}

// Runs a rewrite preset against a transcript through the shared chat client. `isConfigured`
// mirrors the client's gate (cloud consent granted + OpenAI key present) so a caller can guard
// and route to consent/Settings instead of firing an unconfigured request. Temperature is pinned
// to 0 for stable, deterministic rewrites (ported from the desktop post-processing shape).
struct Rewriter {
    let client: ChatLLM
    let model: String

    var isConfigured: Bool { client.isConfigured }

    /// Apply `preset` to `transcript`, returning the trimmed rewritten text. Throws on an empty
    /// transcript (nothing to rewrite) or any client failure so the caller can surface it.
    func run(preset: RewritePreset, transcript: String) async throws -> String {
        let m = RewritePromptBuilder.messages(preset: preset, transcript: transcript)
        guard !m.user.isEmpty else { throw Self.err("There's nothing to rewrite.") }
        let messages = [ChatMessage(role: "system", content: m.system),
                        ChatMessage(role: "user", content: m.user)]
        let out = try await client.complete(messages: messages, model: model, temperature: 0)
        return out.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func err(_ m: String) -> NSError {
        NSError(domain: "Whisperio.Rewriter", code: 1, userInfo: [NSLocalizedDescriptionKey: m])
    }
}
