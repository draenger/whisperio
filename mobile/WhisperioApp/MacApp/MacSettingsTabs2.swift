#if os(macOS)
import SwiftUI
import AppKit
import AVFoundation
import WhisperioKit

// Native port of wz-tabs.jsx's Providers/Audio/Recordings tab content — the three tabs
// MacSettingsShell (peer-owned) references. Wired to the SAME real SettingsStore fields the
// iOS SettingsView already uses (see SettingsView.swift's modelCategory/transcriptionCategory/
// contentCategory) — no new storage invented, just a Mac-styled presentation of it.

// MARK: - Providers tab (wz-tabs.jsx ProvidersTab)

struct MacProvidersTab: View {
    @AppStorage("wz.split.dark") private var splitDark = true
    @EnvironmentObject private var settings: SettingsStore
    // Slot INDEX, not ProviderID — the same provider may occupy several modelOrder slots
    // (with different pinned models), so positional identity is the only stable one.
    @State private var expanded: Int?

    private var t: WZTheme { .of(splitDark) }
    private var slots: [ProviderSlot] { settings.settings.modelOrder }
    private var available: [ProviderID] {
        ProviderID.allCases.filter { id in !slots.contains { $0.provider == id } }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            MacSettingsSection(
                title: "Provider Chain",
                hint: "First = primary. If it fails, the next one kicks in. Reorder with the arrows."
            ) {
                ForEach(Array(slots.enumerated()), id: \.offset) { idx, slot in
                    chainRow(slot, idx)
                    if expanded == idx {
                        configPanel(slot.provider)
                    }
                    if idx < slots.count - 1 || !available.isEmpty {
                        Divider().overlay(t.line)
                    }
                }
                if !available.isEmpty {
                    Menu {
                        ForEach(available, id: \.self) { id in
                            Button(id.displayName) { addToChain(id) }
                        }
                    } label: {
                        Label("Add provider", systemImage: "plus.circle")
                            .font(WZFont.ui(12.5, .medium))
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()
                }
            }

            MacSettingsSection(
                title: "Intelligence",
                hint: "Speech-to-text uses the provider chain above. Intelligence powers rewrites, command mode and journal summaries."
            ) {
                inUseSummary
                Divider().overlay(t.line)
                HStack(alignment: .top, spacing: 14) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Provider").font(WZFont.ui(14, .medium)).foregroundStyle(t.text)
                        Text(intelligenceStatus).font(WZFont.ui(11.5)).foregroundStyle(t.muted)
                    }
                    Spacer(minLength: 20)
                    Picker("Intelligence provider", selection: intelligenceBinding) {
                        ForEach(IntelligenceProvider.allCases, id: \.self) { provider in
                            Text(intelligenceLabel(provider)).tag(provider)
                        }
                    }
                    .pickerStyle(.menu)
                    .labelsHidden()
                    .fixedSize()
                }
                if showsChatModelPicker {
                    Divider().overlay(t.line)
                    HStack(alignment: .top, spacing: 14) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Chat model").font(WZFont.ui(14, .medium)).foregroundStyle(t.text)
                            Text("The OpenAI model intelligence requests run on.")
                                .font(WZFont.ui(11.5)).foregroundStyle(t.muted)
                        }
                        Spacer(minLength: 20)
                        Picker("Chat model", selection: chatModelBinding) {
                            ForEach(chatModelChoices, id: \.self) { model in
                                Text(model).tag(model)
                            }
                        }
                        .pickerStyle(.menu)
                        .labelsHidden()
                        .fixedSize()
                    }
                }
                if settings.settings.intelligenceProvider == .localModel {
                    Divider().overlay(t.line)
                    HStack(alignment: .top, spacing: 14) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Local model").font(WZFont.ui(14, .medium)).foregroundStyle(t.text)
                            Text(localModelHint)
                                .font(WZFont.ui(11.5)).foregroundStyle(t.muted)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 20)
                        // No bulk Mac download UI — models are fetched from the Models screen on
                        // iPhone/iPad; here we only pick among whatever is already on this Mac's disk.
                        if downloadedLocalModels.isEmpty {
                            Text("None downloaded")
                                .font(WZFont.ui(12.5)).foregroundStyle(t.faint)
                        } else {
                            Picker("Local model", selection: localLLMModelBinding) {
                                ForEach(downloadedLocalModels) { model in
                                    Text(model.name).tag(model.id)
                                }
                            }
                            .pickerStyle(.menu)
                            .labelsHidden()
                            .fixedSize()
                        }
                    }
                }
            }

            MacSettingsSection(title: "Transcription Language") {
                HStack(alignment: .top, spacing: 14) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Language").font(WZFont.ui(14, .medium)).foregroundStyle(t.text)
                        Text("\"auto\" detects the spoken language; an ISO code (e.g. \"en\", \"pl\") pins it.")
                            .font(WZFont.ui(11.5)).foregroundStyle(t.muted)
                    }
                    Spacer(minLength: 20)
                    TextField("auto", text: languageBinding)
                        .textFieldStyle(.roundedBorder)
                        .frame(width: 120)
                }
            }

            MacSettingsSection(
                title: "Custom Vocabulary",
                hint: "Comma-separated terms — names, jargon, acronyms — passed to engines that support a vocabulary hint (also used as the OpenAI transcription prompt)."
            ) {
                TextEditor(text: vocabularyBinding)
                    .font(WZFont.mono(12.5))
                    .frame(minHeight: 70)
                    .padding(6)
                    .background(t.surfaceUp, in: RoundedRectangle(cornerRadius: 6))
                    .overlay(RoundedRectangle(cornerRadius: 6).stroke(t.line, lineWidth: 1))
                MacToggleRow(
                    label: "AI cleanup",
                    description: "Tidy punctuation, casing & spacing after transcription",
                    checked: boolBinding(\.cleanupEnabled)
                )
                MacToggleRow(
                    label: "Fallback engines",
                    description: "If the primary engine fails, walk down the chain above",
                    checked: boolBinding(\.fallbackEnabled)
                )
            }
        }
        .environment(\.wz, t)
    }

    @ViewBuilder
    private func chainRow(_ slot: ProviderSlot, _ idx: Int) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 6) {
                    Text(slotTitle(slot)).font(WZFont.ui(14, idx == 0 ? .semibold : .medium))
                        .foregroundStyle(idx == 0 ? t.accentLite : t.text)
                    if idx == 0 {
                        Text("PRIMARY")
                            .font(WZFont.mono(9, .semibold)).tracking(0.8)
                            .foregroundStyle(t.accentLite)
                            .padding(.horizontal, 5).padding(.vertical, 1)
                            .background(t.accent.opacity(0.15), in: Capsule())
                    }
                }
                Text(statusLine(slot.provider)).font(WZFont.mono(10.5)).foregroundStyle(t.faint)
            }
            Spacer(minLength: 8)
            Button { move(idx, -1) } label: { Image(systemName: "chevron.up") }
                .buttonStyle(.borderless).disabled(idx == 0)
            Button { move(idx, 1) } label: { Image(systemName: "chevron.down") }
                .buttonStyle(.borderless).disabled(idx == slots.count - 1)
            Button { toggleExpand(idx) } label: {
                Image(systemName: expanded == idx ? "chevron.up.circle" : "gearshape")
            }.buttonStyle(.borderless)
            if slots.count > 1 {
                Button { removeSlot(idx) } label: { Image(systemName: "minus.circle") }
                    .buttonStyle(.borderless).foregroundStyle(t.red)
            }
        }
        .padding(.vertical, 4)
        // wz-tabs.jsx:202 — the whole row toggles its config; the Buttons above hit-test
        // first, so move/gear/remove clicks never fall through to the row tap.
        .contentShape(Rectangle())
        .onTapGesture { toggleExpand(idx) }
    }

    /// "Provider · model" when the slot pins a model, plain provider name otherwise.
    private func slotTitle(_ slot: ProviderSlot) -> String {
        slot.model.isEmpty ? slot.provider.displayName : "\(slot.provider.displayName) · \(slot.model)"
    }

    // Inline accordion body directly under its expanded row (wz-tabs.jsx:239-243).
    @ViewBuilder
    private func configPanel(_ id: ProviderID) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            providerConfig(id)
        }
        .padding(12)
        .background(t.surfaceUp, in: RoundedRectangle(cornerRadius: 8))
        .transition(.opacity.combined(with: .move(edge: .top)))
    }

    private func statusLine(_ id: ProviderID) -> String {
        switch id {
        case .onDevice: return "Built-in · ready"
        case .localWhisper: return settings.isEngineReady(.localWhisper) ? "Downloaded" : "Not downloaded"
        case .selfHosted:
            let url = settings.settings.selfHostedURL.trimmingCharacters(in: .whitespaces)
            if url.isEmpty { return "Add your server URL" }
            if case .failure = BaseURLPolicy.validate(url, assumeHTTPForBareHost: true) { return "Rejected · use https" }
            return "Connected · \(url)"
        default:
            let key = key(for: id)
            return key.trimmingCharacters(in: .whitespaces).isEmpty ? "Add API key to connect" : "Connected"
        }
    }

    private func key(for id: ProviderID) -> String {
        switch id {
        case .openAI: return settings.settings.openAIKeyForServer
        case .elevenLabs: return settings.settings.elevenLabsKey
        case .groq: return settings.settings.groqKey
        case .deepgram: return settings.settings.deepgramKey
        case .assemblyAI: return settings.settings.assemblyAIKey
        case .mistral: return settings.settings.mistralKey
        case .replicate: return settings.settings.replicateKey
        default: return ""
        }
    }

    // MARK: - "In use now" summary (wz3 in-use chip, native Mac idiom — REDESIGN.md §1/§4)

    // Two compact rows at the top of the Intelligence section naming the live STT engine and the
    // resolved intelligence (LLM) backend, each with an on-device (green) / cloud (amber) tag.
    // Self-contained on purpose — deliberately NOT the iOS InUseChip (a peer-file type): both rows
    // read REAL resolved state so the summary can never claim a backend that wouldn't actually run.

    private enum InUseBadge { case onDevice, cloud, off }

    private var inUseSummary: some View {
        let stt = inUseSTT
        let llm = inUseLLM
        return VStack(alignment: .leading, spacing: 10) {
            Text("IN USE NOW")
                .font(WZFont.mono(9, .semibold)).tracking(0.8)
                .foregroundStyle(t.faint)
            inUseRow(eyebrow: "SPEECH → TEXT (STT)", provider: stt.provider,
                     model: stt.model, badge: stt.place == .onDevice ? .onDevice : .cloud, place: stt.place.label)
            Divider().overlay(t.line)
            inUseRow(eyebrow: "LANGUAGE MODEL (LLM)", provider: llm.provider,
                     model: llm.model, badge: llm.badge)
        }
    }

    private func inUseRow(eyebrow: String, provider: String, model: String, badge: InUseBadge, place: String? = nil) -> some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(eyebrow)
                    .font(WZFont.mono(9, .semibold)).tracking(0.8).foregroundStyle(t.faint)
                Text(provider).font(WZFont.ui(14, .semibold)).foregroundStyle(t.text)
                Text(model).font(WZFont.mono(10.5)).foregroundStyle(t.muted)
            }
            Spacer(minLength: 12)
            inUseBadgeView(badge, place)
        }
    }

    private func inUseBadgeView(_ badge: InUseBadge, _ place: String?) -> some View {
        let label: String
        let color: Color
        switch badge {
        case .onDevice: label = "on-device"; color = t.green
        case .cloud:    label = "cloud";     color = t.amber
        case .off:      label = "not set";   color = t.faint
        }
        return HStack(spacing: 5) {
            Circle().fill(color).frame(width: 6, height: 6)
            Text(place ?? label).font(WZFont.mono(9, .semibold)).foregroundStyle(color)
        }
        .padding(.horizontal, 8).padding(.vertical, 3)
        .background(color.opacity(0.12), in: Capsule())
        .overlay(Capsule().stroke(color.opacity(0.28), lineWidth: 1))
    }

    /// The engine + model the next dictation runs with —
    /// `.onDevice`/`.localWhisper` resolve to friendly on-device names, cloud engines to their
    /// resolved model (empty = the provider's own default).
    private var inUseSTT: (provider: String, model: String, place: AudioPrivacy) {
        let slot = settings.dictationSlot   // the engine that runs, which is not always the first in the chain
        let resolved = settings.settings.resolvedModel(for: slot)
        let model: String
        switch slot.provider {
        case .onDevice:
            model = "Apple Speech"
        case .localWhisper:
            model = LocalWhisperModel(rawValue: resolved)?.displayName
                ?? (resolved.isEmpty ? "Whisper" : resolved)
        default:
            model = resolved.isEmpty ? "Provider default" : resolved
        }
        return (slot.provider.displayName, model, settings.settings.audioPrivacy(of: slot.provider))
    }

    /// Exactly what `makeChatClient` would serve for the current selection — same resolution order
    /// (explicit local pick → Apple Intelligence → auto's local rung → keyed OpenAI → the honest
    /// unconfigured dead-end) so this row never over-claims a backend the factory wouldn't build.
    private var inUseLLM: (provider: String, model: String, badge: InUseBadge) {
        let s = settings.settings
        let localDownloaded = LocalLLMModelManager.shared.isDownloaded(s.localLLMModel)
        if s.intelligenceProvider == .localModel, localDownloaded {
            return ("Local model", localLLMName(s.localLLMModel), .onDevice)
        }
        let wantsApple = s.intelligenceProvider == .appleIntelligence
            || (s.intelligenceProvider == .auto && !openAIIntelligenceReady)
        if wantsApple, AppleIntelligenceService.isAvailableNow {
            return ("Apple Intelligence", "On-device model", .onDevice)
        }
        if s.intelligenceProvider == .auto, !openAIIntelligenceReady, localDownloaded {
            return ("Local model", localLLMName(s.localLLMModel), .onDevice)
        }
        let usesKeyedOpenAI = openAIIntelligenceReady
            && s.intelligenceProvider != .appleIntelligence
            && s.intelligenceProvider != .localModel
        if usesKeyedOpenAI {
            return ("OpenAI", OpenAIModels.currentText(s.chatModel, at: s.openAIBaseURL), .cloud)
        }
        return ("Not set", "No intelligence backend configured", .off)
    }

    private func localLLMName(_ id: String) -> String {
        LocalLLMCatalog.model(id: id)?.name ?? (id.isEmpty ? "Local model" : id)
    }

    // MARK: - Intelligence (LLM backend — separate axis from the STT chain above)

    /// Mirrors SettingsStore.makeChatClient's OpenAI gate (consent + non-blank key) so this UI
    /// never claims a readiness the factory wouldn't grant.
    private var openAIIntelligenceReady: Bool {
        settings.settings.cloudConsentGranted &&
            !settings.settings.openAIKeyForServer.trimmingCharacters(in: .whitespaces).isEmpty
    }

    /// True exactly when makeChatClient would serve via Apple Intelligence for the current
    /// selection — every other combination lands on the OpenAI path (configured or honestly not),
    /// which is when the chat-model picker matters.
    private var effectiveIntelligenceIsApple: Bool {
        switch settings.settings.intelligenceProvider {
        case .openAI: return false
        // Pinned Apple Intelligence hides the OpenAI chat-model picker even when the runtime
        // is unavailable — makeChatClient deliberately strips the key in that state, so
        // showing OpenAI model chips would imply the cloud serves (mirrors the iOS choice;
        // the status line below carries the "unavailable" honesty).
        case .appleIntelligence: return true
        case .auto: return !openAIIntelligenceReady && AppleIntelligenceService.isAvailableNow
        // The local on-device LLM is its own path — never Apple. Returning false routes the
        // section to the downloaded-model picker below (not the OpenAI chat-model picker),
        // gated by `showsChatModelPicker`.
        case .localModel: return false
        }
    }

    // isAvailableNow already wraps the #if canImport(FoundationModels) + #available(26.0) pair
    // from AppleIntelligenceService — false on any SDK/OS/device that can't actually serve.
    private func intelligenceLabel(_ provider: IntelligenceProvider) -> String {
        switch provider {
        case .auto: return "Auto"
        case .appleIntelligence:
            return AppleIntelligenceService.isAvailableNow
                ? "Apple Intelligence" : "Apple Intelligence (unavailable)"
        case .openAI: return "OpenAI"
        case .localModel: return "Local model"
        }
    }

    private var intelligenceStatus: String {
        if effectiveIntelligenceIsApple {
            return AppleIntelligenceService.isAvailableNow
                ? "On-device — requests never leave this Mac"
                : "Unavailable on this Mac — intelligence features are off until you switch provider"
        }
        switch settings.settings.intelligenceProvider {
        case .appleIntelligence: return "Unavailable on this Mac — intelligence features are off"
        case .openAI:
            return openAIIntelligenceReady
                ? "OpenAI — key configured" : "Needs an OpenAI API key and cloud consent"
        case .auto:
            return openAIIntelligenceReady
                ? "OpenAI — key configured"
                : "No backend ready — add an OpenAI key or enable Apple Intelligence"
        case .localModel: return localModelStatus
        }
    }

    private var intelligenceBinding: Binding<IntelligenceProvider> {
        Binding(get: { settings.settings.intelligenceProvider },
                set: { var s = settings.settings; s.intelligenceProvider = $0; settings.settings = s })
    }

    /// Blank chatModel means the default everywhere else — surface it as selected.
    private var chatModelBinding: Binding<String> {
        Binding(
            get: { OpenAIModels.currentText(settings.settings.chatModel, at: settings.settings.openAIBaseURL) },
            set: { var s = settings.settings; s.chatModel = $0; settings.settings = s }
        )
    }

    /// A hand-typed model outside the stock one stays visible (and selected) rather than
    /// rendering an empty picker — switching away is a real, intentional overwrite.
    private var chatModelChoices: [String] {
        let base = OpenAIModels.textChoices(at: settings.settings.openAIBaseURL)
        let current = chatModelBinding.wrappedValue
        return base.contains(current) ? base : base + [current]
    }

    // MARK: - Local on-device LLM ("Intelligence") — the .localModel path

    /// The OpenAI chat-model picker belongs only to the cloud path — hidden for Apple
    /// Intelligence (its status line carries the honesty) and for the local model, which shows
    /// its own downloaded-model picker below instead.
    private var showsChatModelPicker: Bool {
        !effectiveIntelligenceIsApple && settings.settings.intelligenceProvider != .localModel
    }

    /// Downloaded on-device LLMs this Mac can actually load — the picker's only choices. Reads
    /// real on-disk truth via `LocalLLMModelStore`, never a fabricated "installed" state, so an
    /// empty list is honest: nothing was downloaded here (there is no Mac download flow).
    private var downloadedLocalModels: [LocalLLMModel] {
        LocalLLMModelManager.shared.availableModels
            .filter { LocalLLMModelManager.shared.isDownloaded($0.id) }
    }

    /// Highlight the stored model when it is genuinely downloaded, otherwise the first
    /// downloaded one — display only (storage stays untouched until the user picks), mirroring
    /// the OpenAI chat-model picker's effective-id idiom above.
    private var effectiveLocalModelID: String {
        let stored = settings.settings.localLLMModel
        let downloaded = downloadedLocalModels
        return downloaded.contains(where: { $0.id == stored }) ? stored : (downloaded.first?.id ?? "")
    }

    private var localLLMModelBinding: Binding<String> {
        Binding(get: { effectiveLocalModelID },
                set: { var s = settings.settings; s.localLLMModel = $0; settings.settings = s })
    }

    /// Honest subtitle for the Local model row — points downloads at iOS when this Mac has none,
    /// since there is no bulk download UI here.
    private var localModelHint: String {
        downloadedLocalModels.isEmpty
            ? "Download models from the Models screen on iPhone or iPad — they appear here once on this Mac."
            : "The on-device model intelligence requests run on — nothing leaves this Mac."
    }

    /// Honest provider-status line for the .localModel pick, reflecting real download state.
    private var localModelStatus: String {
        let downloaded = downloadedLocalModels
        if downloaded.isEmpty {
            return "No models downloaded on this Mac — download one on iPhone or iPad first"
        }
        return downloaded.contains(where: { $0.id == settings.settings.localLLMModel })
            ? "On-device — requests never leave this Mac"
            : "Pick a downloaded model below"
    }

    @ViewBuilder
    private func providerConfig(_ id: ProviderID) -> some View {
        if !settings.unreadableSecrets.isEmpty {
            Text("Saved keys cannot be read right now, so some look empty. Nothing was deleted. To replace one, enter it again.")
                .font(WZFont.ui(12.5)).foregroundStyle(t.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        switch id {
        case .openAI:
            secureField("API Key", binding(\.openAIKeyForServer), placeholder: "sk-…")
            plainField("Base URL (optional)", binding(\.openAIBaseURL), placeholder: "https://api.openai.com/v1")
            baseURLNotice(.openAI, settings.settings.openAIBaseURL)
            if settings.settings.hasOpenAIKeyOfAnotherServer {
                Text("The saved key is for another address and is not sent here. Enter the key for this one.")
                    .font(WZFont.ui(12.5)).foregroundStyle(t.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            plainField("Model (optional)", binding(\.whisperModel), placeholder: OpenAIModels.currentSpeech("", at: settings.settings.openAIBaseURL))
        case .elevenLabs:
            secureField("API Key", binding(\.elevenLabsKey), placeholder: "xi-…")
            plainField("Model (optional)", binding(\.elevenLabsModel), placeholder: "scribe_v2")
        case .groq:
            secureField("API Key", binding(\.groqKey), placeholder: "gsk_…")
            plainField("Model (optional)", binding(\.groqModel), placeholder: "whisper-large-v3-turbo")
        case .deepgram:
            secureField("API Key", binding(\.deepgramKey), placeholder: "dg_…")
            plainField("Model (optional)", binding(\.deepgramModel), placeholder: "nova-3")
        case .assemblyAI:
            secureField("API Key", binding(\.assemblyAIKey), placeholder: "aai_…")
            plainField("Model (optional)", binding(\.assemblyAIModel), placeholder: "universal-2")
        case .mistral:
            secureField("API Key", binding(\.mistralKey), placeholder: "api key…")
            plainField("Model (optional)", binding(\.mistralModel), placeholder: "voxtral-small")
        case .replicate:
            secureField("API Token", binding(\.replicateKey), placeholder: "r8_…")
            plainField("Model (optional)", binding(\.replicateModel), placeholder: "openai/whisper")
        case .selfHosted:
            plainField("Server URL", binding(\.selfHostedURL), placeholder: "http://localhost:8080/v1")
            baseURLNotice(.selfHosted, settings.settings.selfHostedURL)
            secureField("Bearer token (optional)", binding(\.selfHostedKeyForServer), placeholder: "leave blank if none")
            if settings.settings.hasKeyOfAnotherServer {
                Text("The saved key is for another server and is not sent here. If this server needs a key, enter it.")
                    .font(WZFont.ui(12.5)).foregroundStyle(t.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            plainField("Model", binding(\.selfHostedModel), placeholder: "whisper-large-v3")
            Text("When this engine runs, Whisperio sends your audio to this address and nowhere else. It works without the cloud consent.")
                .font(WZFont.ui(12.5)).foregroundStyle(t.muted)
                .fixedSize(horizontal: false, vertical: true)
        case .onDevice:
            Text("Apple Speech needs no configuration and no key. " + (settings.settings.appleAllowOnline
                ? "Apple online speech is on, so audio may be sent to Apple."
                : "Audio never leaves this Mac."))
                .font(WZFont.ui(12.5)).foregroundStyle(t.muted)
        case .localWhisper:
            plainField("Model variant", binding(\.localWhisperModel), placeholder: "openai_whisper-base")
            Text("Manage downloads from the main window's Models screen.")
                .font(WZFont.ui(11.5)).foregroundStyle(t.faint)
        }
    }

    private func secureField(_ label: String, _ text: Binding<String>, placeholder: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(label).font(WZFont.ui(12, .medium)).foregroundStyle(t.muted)
            SecureField(placeholder, text: text).textFieldStyle(.roundedBorder)
        }
    }
    /// Inline policy feedback under a base-URL field (rejection reason, or custom-host warning).
    @ViewBuilder
    private func baseURLNotice(_ provider: ProviderID, _ raw: String) -> some View {
        if !raw.trimmingCharacters(in: .whitespaces).isEmpty {
            switch BaseURLPolicy.validate(raw, assumeHTTPForBareHost: provider == .selfHosted) {
            case .failure(let error):
                Text(error.localizedDescription)
                    .font(WZFont.ui(11.5)).foregroundStyle(t.red)
                    .fixedSize(horizontal: false, vertical: true)
            case .success(let url):
                if provider != .selfHosted, !BaseURLPolicy.isOfficialHost(provider: provider, url: url) {
                    Text("Custom host — your key and audio go to this server, not to OpenAI.")
                        .font(WZFont.ui(11.5)).foregroundStyle(t.amber)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func plainField(_ label: String, _ text: Binding<String>, placeholder: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(label).font(WZFont.ui(12, .medium)).foregroundStyle(t.muted)
            TextField(placeholder, text: text).textFieldStyle(.roundedBorder)
        }
    }

    // MARK: - Chain mutation (operates on the real modelOrder by slot INDEX — providerChain's
    // setter only moves a primary, and provider-keyed lookups would mistarget duplicate slots).

    private func toggleExpand(_ idx: Int) {
        withAnimation(.easeOut(duration: 0.18)) { expanded = expanded == idx ? nil : idx }
    }

    private func move(_ idx: Int, _ dir: Int) {
        var s = settings.settings
        let j = idx + dir
        guard s.modelOrder.indices.contains(idx), s.modelOrder.indices.contains(j) else { return }
        s.modelOrder.swapAt(idx, j)
        settings.settings = s
        // Keep the open accordion attached to the slot it was on.
        if expanded == idx { expanded = j } else if expanded == j { expanded = idx }
    }

    private func addToChain(_ id: ProviderID) {
        var s = settings.settings
        s.modelOrder.append(ProviderSlot(provider: id))
        settings.settings = s
        withAnimation(.easeOut(duration: 0.18)) { expanded = s.modelOrder.count - 1 }
    }

    private func removeSlot(_ idx: Int) {
        var s = settings.settings
        guard s.modelOrder.count > 1, s.modelOrder.indices.contains(idx) else { return }
        s.modelOrder.remove(at: idx)
        settings.settings = s
        if let open = expanded {
            if open == idx { expanded = nil } else if open > idx { expanded = open - 1 }
        }
    }

    private var languageBinding: Binding<String> {
        Binding(get: { settings.settings.language },
                set: { var s = settings.settings; s.language = $0; settings.settings = s })
    }
    private var vocabularyBinding: Binding<String> {
        Binding(get: { settings.settings.customVocabulary },
                set: { var s = settings.settings; s.customVocabulary = $0; settings.settings = s })
    }
    private func binding(_ keyPath: WritableKeyPath<WhisperioSettings, String>) -> Binding<String> {
        Binding(get: { settings.settings[keyPath: keyPath] },
                set: { var s = settings.settings; s[keyPath: keyPath] = $0; settings.settings = s })
    }
    private func boolBinding(_ keyPath: WritableKeyPath<WhisperioSettings, Bool>) -> Binding<Bool> {
        Binding(get: { settings.settings[keyPath: keyPath] },
                set: { var s = settings.settings; s[keyPath: keyPath] = $0; settings.settings = s })
    }
}

// MARK: - Audio tab (wz-tabs.jsx Audio — input device + save-recordings)

private struct MacInputDevice: Identifiable, Hashable {
    let id: String   // uniqueID, "" = System Default
    let name: String
}

struct MacAudioTab: View {
    @AppStorage("wz.split.dark") private var splitDark = true
    @AppStorage("wz.mac.inputDevice") private var savedDeviceID = ""
    @EnvironmentObject private var settings: SettingsStore
    @State private var devices: [MacInputDevice] = [MacInputDevice(id: "", name: "System Default")]

    private var t: WZTheme { .of(splitDark) }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            MacSettingsSection(
                title: "Input Device",
                hint: "Applies the next time dictation starts. If Live Dictation hasn't picked up a device change yet, the label here still reflects your saved choice."
            ) {
                Picker("Microphone", selection: $savedDeviceID) {
                    ForEach(devices) { d in
                        Text(d.name).tag(d.id)
                    }
                }
                .pickerStyle(.menu)
                .labelsHidden()
            }

            MacSettingsSection(title: "Recording History") {
                MacToggleRow(
                    label: "Save recordings",
                    description: "Keep a local history of past dictations",
                    checked: boolBinding(\.saveRecordings)
                )
            }
        }
        .environment(\.wz, t)
        .onAppear(perform: refreshDevices)
    }

    private func refreshDevices() {
        let found = AVCaptureDevice.devices(for: .audio)
            .map { MacInputDevice(id: $0.uniqueID, name: $0.localizedName) }
        devices = [MacInputDevice(id: "", name: "System Default")] + found
        // A previously-saved device that vanished (unplugged) still shows via its saved id
        // until reselected — avoid silently snapping back to System Default.
        if !devices.contains(where: { $0.id == savedDeviceID }) && !savedDeviceID.isEmpty {
            devices.append(MacInputDevice(id: savedDeviceID, name: "\(savedDeviceID) (disconnected)"))
        }
    }

    private func boolBinding(_ keyPath: WritableKeyPath<WhisperioSettings, Bool>) -> Binding<Bool> {
        Binding(get: { settings.settings[keyPath: keyPath] },
                set: { var s = settings.settings; s[keyPath: keyPath] = $0; settings.settings = s })
    }
}

// MARK: - Recordings tab (wz-tabs.jsx Recordings — storage summary + reveal-in-Finder)

struct MacRecordingsTab: View {
    @AppStorage("wz.split.dark") private var splitDark = true
    @EnvironmentObject private var settings: SettingsStore
    @EnvironmentObject private var recordings: RecordingsStore
    @State private var totalBytes: Int64 = 0

    private var t: WZTheme { .of(splitDark) }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            MacSettingsSection(title: "Storage") {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(recordings.items.count) recording\(recordings.items.count == 1 ? "" : "s")")
                            .font(WZFont.ui(14, .semibold)).foregroundStyle(t.text)
                        Text(Self.format(totalBytes) + " of audio on this Mac")
                            .font(WZFont.ui(12))
                            .foregroundStyle(t.muted)
                    }
                    Spacer()
                    Button {
                        NSWorkspace.shared.open(AudioStore.folder)
                    } label: {
                        Label("Reveal in Finder", systemImage: "folder")
                    }
                }
            }

            MacSettingsSection(title: "History") {
                MacToggleRow(
                    label: "Save recordings",
                    description: "Keep a local history of past dictations",
                    checked: boolBinding(\.saveRecordings)
                )
            }
        }
        .environment(\.wz, t)
        .onAppear(perform: measure)
    }

    private func measure() {
        totalBytes = AudioStore.allFiles().reduce(0) {
            $0 + Int64((try? $1.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        }
    }

    private static func format(_ bytes: Int64) -> String {
        guard bytes > 0 else { return "0 MB" }
        let mb = Double(bytes) / 1_048_576
        if mb < 0.1 { return String(format: "%.0f KB", max(1, Double(bytes) / 1024)) }
        if mb < 1000 { return String(format: mb < 10 ? "%.1f MB" : "%.0f MB", mb) }
        return String(format: "%.1f GB", mb / 1024)
    }

    private func boolBinding(_ keyPath: WritableKeyPath<WhisperioSettings, Bool>) -> Binding<Bool> {
        Binding(get: { settings.settings[keyPath: keyPath] },
                set: { var s = settings.settings; s[keyPath: keyPath] = $0; settings.settings = s })
    }
}
#endif
