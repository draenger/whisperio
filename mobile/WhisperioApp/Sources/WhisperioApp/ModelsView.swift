import SwiftUI
import WhisperioKit
#if canImport(FoundationModels)
import FoundationModels
#endif

// Real "On-device models" screen (design's modelsList page, mob-settings.jsx:520 /
// M_MODELS in mob-core.jsx). This used to duplicate SettingsView's cloud-engine picker
// (OpenAI/ElevenLabs cards + consent sheet); that's gone — cloud engines are configured
// under Settings ▸ Remote connectors only. This screen is on-device engines exclusively:
// Apple Speech (always available), Apple Intelligence (cleanup & summaries, gated on real
// `SystemLanguageModel` availability via `AppleIntelligenceService`) and local Whisper
// (WhisperKit), backed by real download state/progress/on-disk sizes from
// `LocalWhisperModelManager` — no mocked percentages or hardcoded sizes once a model is on disk.
struct ModelsView: View {
    @Environment(\.wz) private var t
    @EnvironmentObject private var settings: SettingsStore
    @EnvironmentObject private var models: LocalWhisperModelManager
    // On-device LLM ("Intelligence") download/progress state — a process-wide singleton, so it's
    // observed here without needing an environment injection AppShell doesn't do for it.
    @StateObject private var llmModels = LocalLLMModelManager.shared
    var onBack: () -> Void

    @State private var pendingRemove: LocalWhisperModel?
    @State private var pendingLLMRemove: LocalLLMModel?

    /// Design order (M_MODELS: whisper-s, whisper-b, whisper-t — "Higher accuracy" first,
    /// "Fastest" last), independent of `LocalWhisperModel`'s own `CaseIterable` declaration
    /// order.
    private static let variantOrder: [LocalWhisperModel] = [.small, .base, .tiny]

    private var engine: ProviderID { settings.settings.primaryProvider }
    /// Whether the audio of the next dictation may leave the device, fallbacks included.
    private var audioMayLeave: Bool { settings.dictationPrivacy != .onDevice }

    // MARK: - "In use now" panel (wz3 §1)

    // The two active engines as stacked chips at the top of the list — REAL state, never a mock:
    // STT resolves from the primary provider + its model, LLM mirrors makeChatClient()'s own
    // resolution so the panel names the backend that would actually serve a request. Kept as one
    // shallow computed view (chips are pure presentation types in InUseChip.swift).
    private var inUseNowPanel: some View {
        InUseNowPanel(stt: sttChip, llm: llmChip)
    }

    private var sttChip: InUseChip {
        let s = settings.settings
        let slot = settings.dictationSlot   // the engine that runs, which is not always the first in the order
        let id = slot.provider
        let model: String
        switch id {
        case .onDevice:
            model = "Apple Speech"
        case .localWhisper:
            let raw = s.resolvedModel(for: slot)
            model = LocalWhisperModel(rawValue: raw)?.displayName ?? (raw.isEmpty ? "Whisper" : raw)
        default:
            let raw = s.resolvedModel(for: slot)
            model = raw.isEmpty ? cloudDefaultModel(id) : raw
        }
        return InUseChip(eyebrow: "Speech → text (STT)", provider: id.displayName,
                         model: model, isCloud: s.audioPrivacy(of: id) != .onDevice, icon: s.isCloud(id) ? "cloud" : "cpu",
                         place: s.audioPrivacy(of: id).label)
    }

    /// Built-in default model name for a cloud engine whose per-engine model is unset — mirrors
    /// SettingsView.slotModelLabel's defaults so the two screens name the same thing.
    private func cloudDefaultModel(_ id: ProviderID) -> String {
        switch id {
        case .openAI: return OpenAIModels.currentSpeech("", at: settings.settings.openAIBaseURL)
        case .elevenLabs: return "Scribe"
        default: return "Default model"
        }
    }

    private var llmChip: InUseChip {
        let r = resolvedLLM(settings.settings)
        return InUseChip(eyebrow: "Language model (LLM)", provider: r.provider,
                         model: r.model, isCloud: r.isCloud, icon: r.isCloud ? "cloud" : "spark")
    }

    /// Resolve the intelligence backend the way `SettingsStore.makeChatClient()` does, but for
    /// display: which provider/model would actually serve, and whether it's on-device or cloud.
    private func resolvedLLM(_ s: WhisperioSettings) -> (provider: String, model: String, isCloud: Bool) {
        let openAIReady = s.cloudConsentGranted
            && !s.openAIKeyForServer.trimmingCharacters(in: .whitespaces).isEmpty

        // Explicit local-model pick — name the selected GGUF (whether or not it's on disk yet, so
        // the panel matches the Intelligence picker's selection; the model line states download state).
        if s.intelligenceProvider == .localModel {
            if let m = LocalLLMCatalog.model(id: s.localLLMModel) {
                return (m.name, llmModels.isDownloaded(m.id) ? "On-device · local model"
                                                            : "On-device · not downloaded", false)
            }
            return ("Not set — tap to choose", "Pick a local model below", false)
        }

        // Apple Intelligence when it would actually serve (pinned, or auto with no OpenAI key) AND
        // it's genuinely available on this device right now.
        let wantsApple = s.intelligenceProvider == .appleIntelligence
            || (s.intelligenceProvider == .auto && !openAIReady)
        if wantsApple, AppleIntelligenceService.isAvailableNow {
            return ("Apple Intelligence", "On-device · Foundation Models", false)
        }

        // Auto's last on-device rung: a downloaded local model beats the unconfigured-OpenAI dead end.
        if s.intelligenceProvider == .auto, !openAIReady,
           let m = LocalLLMCatalog.model(id: s.localLLMModel), llmModels.isDownloaded(m.id) {
            return (m.name, "On-device · local model", false)
        }

        // Keyed OpenAI — an explicit .openAI pick, or .auto with a configured key.
        if openAIReady, s.intelligenceProvider != .appleIntelligence,
           s.intelligenceProvider != .localModel {
            return ("OpenAI", OpenAIModels.currentText(s.chatModel, at: s.openAIBaseURL), true)
        }

        // Nothing resolves to a working backend — honest, not a fabricated "ready".
        return ("Not set — tap to choose", "Apple Intelligence, OpenAI or a local model", false)
    }

    var body: some View {
        ScreenScaffold {
            VStack(spacing: 0) {
                WHeader(title: "On-device models", onBack: onBack)
                ScrollView(showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 16) {
                        inUseNowPanel
                        privacyBanner
                        modelsGroup
                        intelligenceModelsGroup
                        appleEngineGroup
                    }
                    .padding(.horizontal, 16).padding(.top, 6).padding(.bottom, 28)
                }
            }
        }
        // Re-scan disk state on appear — a model downloaded in a prior session, or removed
        // via Files.app, must show correctly without relaunching (LocalWhisperModelManager's
        // own doc comment on refreshFromDisk()).
        .onAppear {
            models.refreshFromDisk()
            llmModels.refreshFromDisk()
        }
        .alert("Download failed",
               isPresented: Binding(get: { models.lastError != nil },
                                    set: { if !$0 { models.lastError = nil } })) {
            Button("OK", role: .cancel) { models.lastError = nil }
        } message: {
            Text(models.lastError ?? "")
        }
        .alert("Download failed",
               isPresented: Binding(get: { llmModels.lastError != nil },
                                    set: { if !$0 { llmModels.lastError = nil } })) {
            Button("OK", role: .cancel) { llmModels.lastError = nil }
        } message: {
            Text(llmModels.lastError ?? "")
        }
        .confirmationDialog("Remove this model? You’ll need to download it again to use it.",
                             isPresented: Binding(get: { pendingRemove != nil },
                                                  set: { if !$0 { pendingRemove = nil } }),
                             titleVisibility: .visible) {
            if let variant = pendingRemove {
                Button("Remove", role: .destructive) { removeModel(variant) }
            }
            Button("Cancel", role: .cancel) { pendingRemove = nil }
        }
        .confirmationDialog("Remove this model? You’ll need to download it again to use it.",
                             isPresented: Binding(get: { pendingLLMRemove != nil },
                                                  set: { if !$0 { pendingLLMRemove = nil } }),
                             titleVisibility: .visible) {
            if let model = pendingLLMRemove {
                Button("Remove", role: .destructive) { removeLLM(model) }
            }
            Button("Cancel", role: .cancel) { pendingLLMRemove = nil }
        }
    }

    private var privacyBanner: some View {
        HStack(spacing: 9) {
            WIcon(audioMayLeave ? "cloud" : "shield", size: 18).foregroundStyle(audioMayLeave ? t.amber : t.green)
            Text(settings.dictationPrivacyNote)
                .font(WZFont.ui(13)).foregroundStyle(t.text)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background((audioMayLeave ? t.amber : t.green).opacity(t.dark ? 0.10 : 0.08), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke((audioMayLeave ? t.amber : t.green).opacity(t.dark ? 0.22 : 0.20), lineWidth: 1))
        .padding(.bottom, 5)
    }

    // MARK: - Models group (Apple Speech + Whisper variants)

    private var modelsGroup: some View {
        // R10: this group renders with no section label (design's modelsList page has none) —
        // SettGroup's title is optional now; omitting it entirely drops the synthetic "Models"
        // header this screen used to force.
        SettGroup {
            appleRow
            appleIntelligenceRow
            ForEach(Self.variantOrder, id: \.rawValue) { variant in
                whisperRow(variant, last: variant == Self.variantOrder.last)
            }
        }
    }

    private var appleRow: some View {
        let active = settings.settings.primaryProvider == .onDevice
        return SettRow(icon: "cpu", label: "Apple Speech", sub: "Built-in · \(settings.settings.audioPrivacy(of: .onDevice).label) · System", last: false) {
            if active {
                // S8: the design's "active" state is always an unboxed dot+label indicator
                // (no pill/border/background) — matches the installed+active Whisper row below,
                // not a boxed "Default" capsule.
                HStack(spacing: 6) {
                    Circle().fill(t.green).frame(width: 7, height: 7)
                    Text("Active").font(WZFont.mono(11, .semibold)).foregroundStyle(t.green)
                }
            } else {
                Button { useApple() } label: { pill("Use") }.buttonStyle(.plain)
            }
        }
    }

    // MARK: - Apple Intelligence (R6)

    // Real availability, never a hardcoded state — backed by `AppleIntelligenceService`
    // (Engine/AppleIntelligenceService.swift), a thin passthrough over
    // `SystemLanguageModel.default.availability` gated to iOS/macOS 26+. On any OS/SDK where
    // FoundationModels isn't available this always reads as `.deviceNotEligible`, which is
    // honest (the capability genuinely isn't available there).
    private enum AppleIntelligenceRowState: Equatable {
        case active          // available + currently serving as the chat client
        case ready           // available, but OpenAI is configured and preferred
        case deviceNotEligible
        case notEnabled
        case preparing
    }

    private var appleIntelligenceState: AppleIntelligenceRowState {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, macOS 26.0, *) {
            switch AppleIntelligenceService.availability {
            case .available:
                // Mirrors makeChatClient()'s own gate (SettingsStore.swift), including the
                // explicit intelligenceProvider pin: pinned OpenAI never serves via Apple
                // Intelligence; pinned Apple Intelligence always does when available; .auto
                // prefers a configured OpenAI key as explicit user intent.
                switch settings.settings.intelligenceProvider {
                case .openAI: return .ready
                // A pinned on-device LLM is the chosen intelligence backend — Apple Intelligence
                // is available here but not the one serving, i.e. ready, not active.
                case .localModel: return .ready
                case .appleIntelligence: return .active
                case .auto:
                    let openAIReady = settings.settings.cloudConsentGranted &&
                        !settings.settings.openAIKeyForServer.trimmingCharacters(in: .whitespaces).isEmpty
                    return openAIReady ? .ready : .active
                }
            case .unavailable(let reason):
                switch reason {
                case .deviceNotEligible: return .deviceNotEligible
                case .appleIntelligenceNotEnabled: return .notEnabled
                case .modelNotReady: return .preparing
                @unknown default: return .deviceNotEligible
                }
            @unknown default:
                return .deviceNotEligible
            }
        }
        #endif
        return .deviceNotEligible
    }

    private var appleIntelligenceRow: some View {
        let state = appleIntelligenceState
        let sub = state == .notEnabled
            ? "Turn on Apple Intelligence in Settings"
            : "Cleanup & summaries · on-device"
        return SettRow(icon: "cpu", label: "Apple Intelligence", sub: sub, last: false) {
            switch state {
            case .active:
                HStack(spacing: 6) {
                    Circle().fill(t.green).frame(width: 7, height: 7)
                    Text("Active").font(WZFont.mono(11, .semibold)).foregroundStyle(t.green)
                }
            case .ready:
                tagPill("Ready")
            case .deviceNotEligible:
                tagPill("A17+ / M-series")
            case .notEnabled:
                EmptyView()
            case .preparing:
                tagPill("Preparing…")
            }
        }
    }

    // Design's modelsList tag style (mob-settings.jsx:527): capsule, faint text, surfaceUp
    // background, hairline border.
    private func tagPill(_ text: String) -> some View {
        Text(text)
            .font(WZFont.mono(10)).foregroundStyle(t.faint)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(t.surfaceUp, in: Capsule())
            .overlay(Capsule().stroke(t.line, lineWidth: 1))
    }

    private func whisperRow(_ variant: LocalWhisperModel, last: Bool) -> some View {
        let state = models.state[variant] ?? .notStarted
        return SettRow(icon: "download", label: variant.displayName, sub: subLabel(variant, state), last: last) {
            trailing(variant, state)
        }
    }

    /// "<subtitle> · <size>" — the estimate before download, real on-disk size once installed
    /// (never the hardcoded estimate once the model is actually on disk), live percentage while
    /// downloading. Mirrors `${m.sub} · ${m.size}` in mob-settings.jsx, with the estimate marked
    /// "~" since it's a pre-download figure, not a measurement.
    private func subLabel(_ variant: LocalWhisperModel, _ state: LocalWhisperModelManager.DownloadState) -> String {
        switch state {
        case .notStarted, .failed:
            return "\(variant.subtitle) · ~\(byteString(variant.approximateDownloadSizeBytes))"
        case .downloading(let fraction):
            return "\(variant.subtitle) · \(Int((fraction * 100).rounded()))% downloaded"
        case .installed:
            let bytes = models.onDiskSizeBytes(variant) ?? variant.approximateDownloadSizeBytes
            return "\(variant.subtitle) · \(byteString(bytes))"
        }
    }

    private func byteString(_ bytes: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }

    @ViewBuilder private func trailing(_ variant: LocalWhisperModel, _ state: LocalWhisperModelManager.DownloadState) -> some View {
        switch state {
        case .notStarted:
            getButton(variant)
        case .downloading(let fraction):
            HStack(spacing: 8) {
                Text("\(Int((fraction * 100).rounded()))%")
                    .font(WZFont.mono(11)).foregroundStyle(t.accentLite)
                Button { models.cancel(variant) } label: {
                    WIcon("x", size: 11).foregroundStyle(t.muted)
                        .frame(width: 22, height: 22)
                        .background(t.surfaceUp, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).stroke(t.line, lineWidth: 1))
                }
                .buttonStyle(.plain)
            }
        case .failed:
            getButton(variant, title: "Retry")
        case .installed:
            if isActive(variant) {
                HStack(spacing: 6) {
                    Circle().fill(t.green).frame(width: 7, height: 7)
                    Text("Active").font(WZFont.mono(11, .semibold)).foregroundStyle(t.green)
                }
            } else {
                HStack(spacing: 8) {
                    Button { useModel(variant) } label: { pill("Use") }.buttonStyle(.plain)
                    Button { pendingRemove = variant } label: {
                        WIcon("trash", size: 13).foregroundStyle(t.muted)
                            .frame(width: 26, height: 26)
                            .background(t.surfaceUp, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(t.line, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func getButton(_ variant: LocalWhisperModel, title: String = "Get") -> some View {
        Button { startDownload(variant) } label: {
            Text(title)
                .font(WZFont.ui(12, .semibold)).foregroundStyle(t.accentLite)
                .padding(.horizontal, 12).padding(.vertical, 5)
                .background(t.accent.opacity(0.14), in: Capsule())
                .overlay(Capsule().stroke(t.hair, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }

    private func pill(_ title: String) -> some View {
        Text(title)
            .font(WZFont.ui(13, .semibold)).foregroundStyle(t.accentLite)
            .padding(.horizontal, 13).padding(.vertical, 7)
            .background(t.surfaceUp, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).stroke(t.line, lineWidth: 1))
    }

    // MARK: - On-device intelligence (downloadable LLMs)

    // Downloadable local text LLMs ("Intelligence") for devices without Apple Intelligence —
    // rewrites, command mode and journal summaries run entirely on-device off a GGUF. Mirrors the
    // Whisper rows above: real download/progress/on-disk-size state from `LocalLLMModelManager`,
    // never a fabricated percentage or size. The whole catalog is listed (not just the RAM-eligible
    // subset) so a model this device can't load is shown honestly as gated rather than vanishing.

    /// Catalog ids whose quant this device's physical RAM can actually load — the manager's own
    /// gate. Everything else is rendered but marked unavailable with a RAM note.
    private var availableLLMIDs: Set<String> {
        Set(llmModels.availableModels.map(\.id))
    }

    private var intelligenceModelsGroup: some View {
        let available = availableLLMIDs
        return VStack(alignment: .leading, spacing: 6) {
            SettGroup(title: "On-device intelligence") {
                ForEach(Array(LocalLLMCatalog.all.enumerated()), id: \.element.id) { index, model in
                    llmRow(model, available: available.contains(model.id),
                           last: index == LocalLLMCatalog.all.count - 1)
                }
            }
            Text("Downloadable local models for rewrites, command mode and journal summaries — no cloud, no Apple Intelligence needed. Pick one here, then set “Local model” as your Intelligence provider in Settings.")
                .font(WZFont.mono(11)).foregroundStyle(t.faint).lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.leading, 4)
        }
    }

    private func llmRow(_ model: LocalLLMModel, available: Bool, last: Bool) -> some View {
        let state = llmModels.state[model.id] ?? .notStarted
        return SettRow(icon: "spark", label: model.name,
                       sub: llmSubLabel(model, state, available: available), last: last) {
            llmTrailing(model, state, available: available)
        }
    }

    /// "<blurb> · <size>" — estimate before download, real on-disk size once installed, live
    /// percentage while downloading. A RAM-gated model instead states the requirement honestly.
    private func llmSubLabel(_ model: LocalLLMModel,
                             _ state: LocalLLMModelManager.DownloadState, available: Bool) -> String {
        guard available else {
            return "\(model.blurb) · needs \(model.minRAMGB) GB RAM"
        }
        switch state {
        case .notStarted, .failed:
            return "\(model.blurb) · ~\(byteString(model.approximateDownloadSizeBytes))"
        case .downloading(let fraction):
            return "\(model.blurb) · \(Int((fraction * 100).rounded()))% downloaded"
        case .installed:
            let bytes = llmModels.onDiskSizeBytes(model.id) ?? model.approximateDownloadSizeBytes
            return "\(model.blurb) · \(byteString(bytes))"
        }
    }

    @ViewBuilder private func llmTrailing(_ model: LocalLLMModel,
                                          _ state: LocalLLMModelManager.DownloadState, available: Bool) -> some View {
        if !available {
            tagPill("Needs \(model.minRAMGB) GB")
        } else {
            switch state {
            case .notStarted:
                llmGetButton(model)
            case .downloading(let fraction):
                // LocalLLMModelManager exposes no cancel hook (its URLSession download task isn't
                // retained for cancellation), so — unlike the Whisper row — there is no ✕ button:
                // show live progress only rather than a control that can't do anything.
                Text("\(Int((fraction * 100).rounded()))%")
                    .font(WZFont.mono(11)).foregroundStyle(t.accentLite)
            case .failed:
                llmGetButton(model, title: "Retry")
            case .installed:
                if isLLMActive(model) {
                    HStack(spacing: 6) {
                        Circle().fill(t.green).frame(width: 7, height: 7)
                        Text("Active").font(WZFont.mono(11, .semibold)).foregroundStyle(t.green)
                    }
                } else {
                    HStack(spacing: 8) {
                        Button { useLLM(model) } label: { pill("Use") }.buttonStyle(.plain)
                        Button { pendingLLMRemove = model } label: {
                            WIcon("trash", size: 13).foregroundStyle(t.muted)
                                .frame(width: 26, height: 26)
                                .background(t.surfaceUp, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(t.line, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
    }

    private func llmGetButton(_ model: LocalLLMModel, title: String = "Get") -> some View {
        Button { startLLMDownload(model) } label: {
            Text(title)
                .font(WZFont.ui(12, .semibold)).foregroundStyle(t.accentLite)
                .padding(.horizontal, 12).padding(.vertical, 5)
                .background(t.accent.opacity(0.14), in: Capsule())
                .overlay(Capsule().stroke(t.hair, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }

    // Apple's own "use the network when the on-device model isn't available" behavior —
    // parented under Models here (design's modelsList page), not Transcription.
    private var appleEngineGroup: some View {
        SettGroup(title: "Apple engine") {
            SettRow(icon: "globe", label: "Apple online speech",
                    sub: "Use Apple’s servers when the on-device model isn’t available · audio leaves the device",
                    last: true) {
                WToggle(on: boolBinding(\.appleAllowOnline))
            }
        }
    }

    // MARK: - Actions

    /// Whether `variant` is the currently active engine+model — slot 0 is `.localWhisper`
    /// *and* resolves (pinned model, or the per-engine selected model for a modelless slot)
    /// to this exact variant.
    private func isActive(_ variant: LocalWhisperModel) -> Bool {
        guard let slot = settings.settings.modelOrder.first, slot.provider == .localWhisper else { return false }
        return settings.settings.resolvedModel(for: slot) == variant.rawValue
    }

    private func useApple() {
        var s = settings.settings
        s.setPrimaryProvider(.onDevice)
        settings.settings = s
    }

    /// Promote local Whisper to slot 0 and pin this exact variant. `setPrimaryProvider` alone
    /// would reuse whatever model a pre-existing `.localWhisper` slot had pinned — explicitly
    /// overwriting slot 0's model afterward guarantees the row just tapped is the one that
    /// actually becomes active, never a stale previously-used variant.
    private func useModel(_ variant: LocalWhisperModel) {
        var s = settings.settings
        s.localWhisperModel = variant.rawValue
        s.setPrimaryProvider(.localWhisper)
        if !s.modelOrder.isEmpty { s.modelOrder[0].model = variant.rawValue }
        settings.settings = s
    }

    private func startDownload(_ variant: LocalWhisperModel) {
        // `download(_:)` already records real failures onto `models.lastError` (bound to the
        // alert above) and rethrows — the catch here just needs to stop an unhandled-error
        // warning; there is nothing further to do with a failure this call site doesn't
        // already surface honestly.
        Task { try? await models.download(variant) }
    }

    private func removeModel(_ variant: LocalWhisperModel) {
        let wasActive = isActive(variant)
        do {
            try models.delete(variant)
        } catch {
            // delete(_:) doesn't set lastError itself (only download(_:) does) — surface a
            // real removal failure through the same alert rather than swallowing it.
            models.lastError = error.localizedDescription
        }
        pendingRemove = nil
        // A removed-but-still-primary model would leave the chain pointed at a variant that
        // no longer exists on disk. Fall back to Apple Speech honestly rather than silently
        // relying on fallback-chain behavior the user may not have enabled.
        if wasActive { useApple() }
    }

    // MARK: - On-device intelligence actions

    /// Whether `model` is the on-device LLM currently serving intelligence — provider pinned to
    /// `.localModel` AND this exact model selected. A model that's merely selected while the
    /// provider is on OpenAI/Apple is not "Active"; tapping Use makes it so (mirrors the Whisper
    /// row's "Use" = "use this now", not merely "remember this choice").
    private func isLLMActive(_ model: LocalLLMModel) -> Bool {
        settings.settings.intelligenceProvider == .localModel
            && settings.settings.localLLMModel == model.id
    }

    /// Pin this local model AND switch Intelligence to it — the same promote-and-pin the Whisper
    /// row's `useModel` does, so the radio selection also becomes the active backend.
    private func useLLM(_ model: LocalLLMModel) {
        var s = settings.settings
        s.localLLMModel = model.id
        s.intelligenceProvider = .localModel
        settings.settings = s
    }

    private func startLLMDownload(_ model: LocalLLMModel) {
        // `download(_:)` records real failures onto `llmModels.lastError` (bound to the alert
        // above) and rethrows — the `try?` only silences the unhandled-error warning; the failure
        // is already surfaced honestly.
        Task { try? await llmModels.download(model) }
    }

    private func removeLLM(_ model: LocalLLMModel) {
        let wasActive = isLLMActive(model)
        do {
            try llmModels.remove(model.id)
        } catch {
            // remove(_:) doesn't set lastError itself — surface a real removal failure through the
            // same alert rather than swallowing it.
            llmModels.lastError = error.localizedDescription
        }
        pendingLLMRemove = nil
        // A removed-but-still-selected local model would leave Intelligence pinned to a GGUF that's
        // gone from disk (makeChatClient would fall through to the unconfigured OpenAI dead-end).
        // Revert to Auto honestly instead.
        if wasActive {
            var s = settings.settings
            s.intelligenceProvider = .auto
            s.localLLMModel = ""
            settings.settings = s
        }
    }

    private func boolBinding(_ keyPath: WritableKeyPath<WhisperioSettings, Bool>) -> Binding<Bool> {
        Binding(get: { settings.settings[keyPath: keyPath] },
                set: { var s = settings.settings; s[keyPath: keyPath] = $0; settings.settings = s })
    }
}
