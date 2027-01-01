import SwiftUI
import AVFoundation
import WhisperioKit
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

// Transcript detail — shows the real transcript with source/privacy badges, plus Copy, Share
// and Rewrite. Rewrite reformats the transcript with a cloud text-LLM (render presets): the
// result is shown in its own card below and persisted onto the recording. (No fake "raw vs
// cleaned" toggle — the engine returns one transcript.)
struct DetailView: View {
    @Environment(\.wz) private var t
    @EnvironmentObject private var recordings: RecordingsStore
    @EnvironmentObject private var settings: SettingsStore
    @EnvironmentObject private var presets: PresetStore
    let r: DemoRecording
    var onBack: () -> Void
    var toast: (String) -> Void
    // Route to Settings when the cloud rewrite is missing an API key (consent alone isn't enough).
    var openSettings: () -> Void = {}
    // Route a Template Builder result into the preset editor (prefilled create-new flow).
    var openPresetEditor: (RewritePreset) -> Void = { _ in }
    // Mirrors PhoneDetail's `initialSheet` prop (mob-screens.jsx) — opens the Rewrite sheet
    // immediately on appear. No vendored JSX caller passes it true either; kept for structural
    // parity so a future real trigger (if one is ever added) has somewhere to plug in. AppShell's
    // single call site leaves this at its default, so today's behavior is unchanged.
    var initialShowRewriteSheet: Bool = false

    // The recording's category, resolved live from the store so a reassignment here shows up
    // on Home too. Seeded from the store on appear (falls back to the recording's own tag).
    @State private var categoryId: String = WZCategories.work.id
    private var category: WZCategory { WZCategories.of(categoryId, with: settings.settings) }

    // Rewrite state — the produced render (seeded from the recording on appear), an in-flight
    // flag for the inline processing card, and the two bottom sheets.
    @State private var render: String?
    @State private var renderPresetID: String?
    @State private var rewriting = false
    @State private var showRewriteSheet = false
    @State private var showConsent = false

    // Conversation state — rename-speaker alert target/text and the in-flight flag for
    // LLM name guessing.
    @State private var renameSpeaker: String?
    @State private var renameText = ""
    @State private var guessingNames = false

    // Retranscribe state — in-flight flag, plus the engine awaiting the "you'll lose the
    // speaker labels" confirmation when a conversation is re-run on a non-diarizing engine.
    @State private var retranscribing = false
    @State private var confirmPlainEngine: ProviderID?
    @StateObject private var playback = PlaybackController()
    // Brief check-flip for the on-card copy affordance (replaces the bottom-bar Copy).
    @State private var copiedInline = false

    // The backing Recording, resolved live from the store so speaker renames (and any
    // cross-device sync) show up immediately. nil for sample rows.
    private var source: Recording? {
        guard let id = r.sourceId else { return nil }
        return recordings.items.first { $0.id == id }
    }
    private var segments: [SpeakerSegment] { source?.segments ?? [] }
    /// From the live record, because retranscribing can send the audio to another engine.
    private var audio: AudioTrail { source?.audioTrail ?? r.audio }
    private var speakerNames: [String: String] { source?.speakerNames ?? [:] }
    private var isConversation: Bool { !segments.isEmpty }
    // The text Copy/Share act on: conversations use the speaker-labeled rendering.
    private var shareableTranscript: String {
        isConversation
            ? SpeakerSegmentBuilder.transcriptText(segments: segments, names: speakerNames)
            : r.title
    }

    var body: some View {
        ZStack {
            ScreenScaffold {
                VStack(spacing: 0) {
                    WHeader(title: "Transcript", onBack: onBack) {
                        moreMenu
                    }
                    ScrollView(showsIndicators: false) {
                        VStack(alignment: .leading, spacing: 12) {
                            HStack(spacing: 8) {
                                SourceBadge(src: r.src)
                                PrivacyBadge.of(audio, small: true).accessibilityLabel(audio.note)
                                Spacer(minLength: 0)
                                categoryMenu
                            }
                            Text("\(r.app) · \(r.when) · \(r.dur) · \(r.words) words")
                                .font(WZFont.mono(11)).foregroundStyle(t.faint)
                            Text(audio.note)
                                .font(WZFont.ui(12.5)).foregroundStyle(t.muted)
                                .fixedSize(horizontal: false, vertical: true)

                            // Real audio playback for kept clips — shown only when the file
                            // actually exists (AudioStore); no player chrome for text-only rows.
                            if let audioURL {
                                playerCard(audioURL)
                            }

                            if isConversation {
                                conversationCard
                            } else {
                                VStack(alignment: .leading, spacing: 0) {
                                    HStack(spacing: 8) {
                                        SectionLabel(text: "Transcript")
                                        Spacer(minLength: 0)
                                        copyOnCard
                                    }
                                    .padding(.bottom, 12)
                                    Text(source?.transcription ?? r.title)
                                        .font(WZFont.ui(17)).foregroundStyle(t.text).lineSpacing(4)
                                        .fixedSize(horizontal: false, vertical: true)
                                        .textSelection(.enabled)
                                }
                                .padding(18)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(t.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                                .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(t.line, lineWidth: 1))
                            }

                            if retranscribing {
                                retranscribingCard
                            }
                            if rewriting {
                                processingCard
                            } else if let render {
                                renderCard(render)
                            }
                        }
                        .padding(.horizontal, 18).padding(.top, 8)
                        .animation(.easeInOut(duration: 0.2), value: rewriting)
                    }

                    // actions — Copy moved onto the transcript card itself (user request,
                    // deviation from the mock's 3-button bar; logged in DELTA-QUEUE).
                    HStack(spacing: 9) {
                        shareButton(shareableTranscript)
                        GhostButton(title: "Rewrite", icon: "spark") { showRewriteSheet = true }
                    }
                    .padding(.horizontal, 18).padding(.top, 12).padding(.bottom, 30)
                }
                .onAppear {
                    categoryId = recordings.categoryId(for: r)
                    render = r.render
                    renderPresetID = r.renderPresetID
                    if initialShowRewriteSheet { showRewriteSheet = true }
                }
            }
            .sheet(isPresented: $showRewriteSheet) {
                RewriteSheet(presets: presets.presets,
                             onPick: pick,
                             onClose: { showRewriteSheet = false })
                    .environment(\.wz, t)
                    #if os(iOS)
                    .presentationDetents([.medium, .large])
                    #endif
            }
            .sheet(isPresented: $showConsent) {
                CloudConsentSheet(provider: .openAI,
                                  settings: settings.settings,
                                  onAccept: grantConsent,
                                  onCancel: { showConsent = false })
                    .environment(\.wz, t)
                    #if os(iOS)
                    .presentationDetents([.medium, .large])
                    #endif
            }
            // "Name this speaker" — a bottom sheet (not a bare alert) so the user can see what
            // that speaker actually said and one-tap a real name already used elsewhere, per
            // the design (mob-screens.jsx:306-325).
            if renameSpeaker != nil {
                renameSheet
            }

            // The informed-consent moment for non-diarizing engines on a conversation: speaker
            // detection needs one of the diarizing cloud engines, so a plain engine drops the
            // labels. A bottom sheet (not a bare alert), matching renameSheet's structure and
            // StorageView's EraseSheet destructive-action pattern — per mob-screens.jsx:331-339.
            if confirmPlainEngine != nil {
                confirmPlainEngineSheet
            }
        }
    }

    // MARK: - Retranscribe

    // The saved clip on disk, if it still exists — retranscription needs the audio.
    private var audioURL: URL? {
        guard let source, !source.filename.isEmpty else { return nil }
        // Durable-first (Documents/Audio), with a self-healing tmp fallback — see AudioStore.
        return AudioStore.url(for: source.filename)
    }

    private var moreMenu: some View {
        Menu {
            Section("Retranscribe audio") {
                if audioURL == nil {
                    Button {} label: {
                        Label("No audio saved", systemImage: "waveform.slash")
                    }
                    .disabled(true)
                } else {
                    engineOption(.onDevice, "Apple Speech — \(settings.settings.audioPrivacy(of: .onDevice).label)", "cpu")
                    engineOption(.openAI, "OpenAI — cloud", "globe")
                    engineOption(.groq, "Groq — cloud", "globe")
                    engineOption(.mistral, "Mistral — cloud", "globe")
                    engineOption(.elevenLabs,
                                 isConversation ? "ElevenLabs — keeps speakers" : "ElevenLabs — cloud",
                                 "globe")
                    engineOption(.deepgram,
                                 isConversation ? "Deepgram — keeps speakers" : "Deepgram — cloud",
                                 "globe")
                    engineOption(.assemblyAI,
                                 isConversation ? "AssemblyAI — keeps speakers" : "AssemblyAI — cloud",
                                 "globe")
                    engineOption(.replicate, "Replicate — cloud", "globe")
                    engineOption(.selfHosted, "Self-hosted — your server", "globe")
                }
            }
            Button(role: .destructive) {
                if let source { recordings.delete(source) }
                onBack()
            } label: {
                Label("Delete note", systemImage: WZIcon.symbol("trash"))
            }
        } label: {
            WIcon("more", size: 17, weight: .regular)
                .foregroundStyle(t.muted)
                .frame(width: 38, height: 38)
                .background(t.surfaceUp, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(t.line, lineWidth: 1))
        }
        .disabled(retranscribing)
    }

    private func engineOption(_ id: ProviderID, _ title: String, _ icon: String) -> some View {
        Button { chooseEngine(id) } label: {
            Label(settings.isEngineReady(id) ? title : "\(title) · set up in Settings",
                  systemImage: WZIcon.symbol(icon))
        }
    }

    private func chooseEngine(_ id: ProviderID) {
        guard settings.isEngineReady(id) else {
            toast(settings.settings.cloudConsentGranted
                  ? "Add the API key in Settings → Models first"
                  : "Cloud engines need consent — Settings → Models")
            openSettings()
            return
        }
        if isConversation && !settings.isDiarizingEngine(id) {
            confirmPlainEngine = id   // inform before dropping the speaker labels
        } else {
            retranscribe(id)
        }
    }

    private func retranscribe(_ id: ProviderID) {
        guard let source, let url = audioURL, !retranscribing else { return }
        retranscribing = true
        Task {
            guard let data = try? Data(contentsOf: url) else {
                retranscribing = false
                toast("Couldn’t read the saved audio")
                return
            }
            let clip = AudioClip(data: data, filename: source.filename, duration: source.duration)
            if settings.isDiarizingEngine(id), isConversation {
                // Conversations re-run through the exact engine the user picked so speakers
                // survive — never substitute a different diarizing engine.
                guard let transcriber = settings.makeDiarizingProvider(id) else {
                    retranscribing = false
                    openSettings()
                    return
                }
                recordings.addAudioTrail(settings.settings.audioTrail(asking: [id]), for: r)
                do {
                    let result = try await transcriber.transcribeDiarized(clip)
                    applyRetranscription(settings.cleanup(result.text), id,
                                         result.segments.isEmpty ? nil : result.segments)
                } catch {
                    retranscribing = false
                    toast("Retranscription failed")
                }
            } else {
                guard let chain = settings.makeSingleEngineChain(id) else {
                    retranscribing = false
                    openSettings()
                    return
                }
                recordings.addAudioTrail(settings.settings.audioTrail(asking: [id]), for: r)
                switch await chain.transcribe(clip) {
                case .success(let tr):
                    applyRetranscription(settings.cleanup(tr.text), tr.provider, nil)
                case .failure:
                    retranscribing = false
                    toast("Retranscription failed")
                }
            }
        }
    }

    private func applyRetranscription(_ text: String, _ provider: ProviderID,
                                      _ newSegments: [SpeakerSegment]?) {
        recordings.setTranscription(text, provider: provider, segments: newSegments, for: r)
        retranscribing = false
        toast("Retranscribed · \(engineName(provider))")
    }

    private func engineName(_ id: ProviderID) -> String {
        switch id {
        case .onDevice: return "Apple Speech"
        case .localWhisper: return "Whisper · on-device"
        case .openAI: return "OpenAI"
        case .elevenLabs: return "ElevenLabs"
        case .groq: return "Groq"
        case .deepgram: return "Deepgram"
        case .assemblyAI: return "AssemblyAI"
        case .mistral: return "Mistral"
        case .replicate: return "Replicate · cloud"
        case .selfHosted: return "Self-hosted · your server"
        }
    }

    private var retranscribingCard: some View {
        HStack(spacing: 11) {
            ProgressView().tint(t.accent)
            Text("Retranscribing…").font(WZFont.mono(13)).foregroundStyle(t.accentLite)
            Spacer(minLength: 0)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(t.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(t.line, lineWidth: 1))
    }

    // MARK: - Rewrite flow

    // A preset was chosen from the sheet. Gate on the rewriter being configured (cloud consent +
    // key): missing consent presents the consent sheet, a missing key routes to Settings — never
    // a silent failure. The meta "Template Builder" preset authors a new template instead of
    // rendering the transcript.
    private func pick(_ preset: RewritePreset) {
        showRewriteSheet = false
        let rewriter = settings.makeRewriter()
        guard rewriter.isConfigured else {
            // Defer so the picker sheet finishes dismissing before we present the next one.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                if !settings.settings.cloudConsentGranted {
                    showConsent = true
                } else {
                    openSettings()   // consented, but no OpenAI key yet
                }
            }
            return
        }
        if preset.isMeta { runTemplateBuilder(preset, rewriter) }
        else { runRewrite(preset, rewriter) }
    }

    private func runRewrite(_ preset: RewritePreset, _ rewriter: Rewriter) {
        rewriting = true
        Task {
            do {
                let out = try await rewriter.run(preset: preset, transcript: shareableTranscript)
                render = out
                renderPresetID = preset.id
                recordings.setRender(out, presetID: preset.id, for: r)
                rewriting = false
            } catch {
                rewriting = false
                toast("Rewrite failed")
            }
        }
    }

    private func runTemplateBuilder(_ preset: RewritePreset, _ rewriter: Rewriter) {
        rewriting = true
        Task {
            do {
                let out = try await rewriter.run(preset: preset, transcript: r.title)
                rewriting = false
                let draft = RewritePreset(id: UUID().uuidString, name: "New template",
                                          prompt: out, icon: "spark")
                openPresetEditor(draft)
            } catch {
                rewriting = false
                toast("Couldn’t build template")
            }
        }
    }

    // Accepting cloud consent from the rewrite flow: persist the grant, then route to Settings if
    // the OpenAI key still isn't set (otherwise the user has everything they need to tap Rewrite).
    private func grantConsent() {
        var s = settings.settings
        s.cloudConsentGranted = true
        settings.settings = s
        showConsent = false
        if settings.settings.openAIKeyForServer.trimmingCharacters(in: .whitespaces).isEmpty {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { openSettings() }
        } else {
            toast("Cloud rewrite enabled")
        }
    }

    // MARK: - Conversation (diarized transcript)

    // Speaker-labeled transcript: one row per segment, the speaker chip is tappable to
    // rename. "Name with AI" reads the conversation for introductions/addressing and fills
    // names in — manual names always win over guesses.
    // 26×26 ghost icon button pinned to the text card's header row — the Copy affordance
    // lives on the content it copies (user request); flips to a green check for ~1.2s.
    private var copyOnCard: some View {
        Button {
            copy(shareableTranscript)
            withAnimation(.easeOut(duration: 0.15)) { copiedInline = true }
            Task {
                try? await Task.sleep(for: .milliseconds(1200))
                withAnimation(.easeOut(duration: 0.2)) { copiedInline = false }
            }
        } label: {
            WIcon(copiedInline ? "check" : "copy", size: 13)
                .foregroundStyle(copiedInline ? t.green : t.muted)
                .frame(width: 26, height: 26)
                .background(t.surfaceUp, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(t.line, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }

    private var conversationCard: some View {
        let order = SpeakerSegmentBuilder.speakerOrder(segments)
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                SectionLabel(text: "Conversation")
                Spacer(minLength: 0)
                copyOnCard
                if guessingNames {
                    ProgressView().tint(t.accent).scaleEffect(0.8)
                } else {
                    Button(action: guessNames) {
                        HStack(spacing: 5) {
                            WIcon("spark", size: 11)
                            Text("Name with AI")
                        }
                        .font(WZFont.mono(10, .semibold))
                        .foregroundStyle(t.accentLite)
                        .padding(.horizontal, 9).padding(.vertical, 4)
                        .background(t.accent.opacity(0.14), in: Capsule())
                        .overlay(Capsule().stroke(t.accent.opacity(0.28), lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.bottom, 14)

            VStack(alignment: .leading, spacing: 14) {
                ForEach(Array(segments.enumerated()), id: \.offset) { _, seg in
                    let color = speakerColor(order.firstIndex(of: seg.speaker) ?? 0)
                    VStack(alignment: .leading, spacing: 5) {
                        Button {
                            renameText = speakerNames[seg.speaker] ?? ""
                            renameSpeaker = seg.speaker
                        } label: {
                            HStack(spacing: 5) {
                                Circle().fill(color).frame(width: 7, height: 7)
                                Text(SpeakerSegmentBuilder.displayName(
                                    for: seg.speaker, names: speakerNames, order: order))
                                WIcon("pencil", size: 8.5)
                            }
                            .font(WZFont.mono(11, .semibold))
                            .foregroundStyle(color)
                        }
                        .buttonStyle(.plain)
                        Text(seg.text)
                            .font(WZFont.ui(16)).foregroundStyle(t.text).lineSpacing(4)
                            .fixedSize(horizontal: false, vertical: true)
                            .textSelection(.enabled)
                    }
                }
            }
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(t.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(t.line, lineWidth: 1))
    }

    // Stable per-speaker accent: the theme accent for the first voice, then distinct hues
    // matching the design (amber, violet, pink, mint, yellow).
    private func speakerColor(_ index: Int) -> Color {
        let palette: [Color] = [t.accent, .hex(0xf59e0b), .hex(0xa78bfa),
                                .hex(0xf472b6), .hex(0x34d399), .hex(0xfbbf24)]
        // Past the 6-hue palette the design falls back to a distinct neutral (t.cyan) —
        // wrapping via modulo would render a 7th speaker in speaker 1's exact accent.
        return index < palette.count ? palette[index] : t.cyan
    }

    private func commitRename() {
        guard let speaker = renameSpeaker else { return }
        var names = speakerNames
        let name = renameText.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty { names.removeValue(forKey: speaker) } else { names[speaker] = name }
        recordings.setSpeakerNames(names, for: r)
        renameSpeaker = nil
    }

    // Real names already assigned to *some* speaker across every recording, so a returning
    // name ("Mara", "Boss") is one tap away next time it comes up — plus a few generic role
    // labels for the common case where no name has been typed anywhere yet. Never the design's
    // sample names (those aren't real data). Deduped and excludes the current speaker's own name.
    private var renameSuggestions: [String] {
        let current = renameSpeaker.flatMap { speakerNames[$0] }
        var seen = Set<String>()
        var out: [String] = []
        for rec in recordings.items {
            guard let names = rec.speakerNames else { continue }
            for name in names.values.sorted() where name != current && !seen.contains(name) {
                seen.insert(name)
                out.append(name)
            }
        }
        for generic in ["Me", "Boss", "Client"] where !seen.contains(generic) {
            seen.insert(generic)
            out.append(generic)
        }
        return out
    }

    // "Name this speaker" as a bottom sheet: the speaker's own quoted segments (so the user
    // can tell who "Speaker 2" actually is) plus one-tap suggestions, above the free-text
    // field — matching mob-screens.jsx:306-325 (design used a native alert before).
    private var renameSheet: some View {
        let speaker = renameSpeaker ?? ""
        let order = SpeakerSegmentBuilder.speakerOrder(segments)
        let color = speakerColor(order.firstIndex(of: speaker) ?? 0)
        let quotes = Array(segments.filter { $0.speaker == speaker }.prefix(3))
        return BottomSheet(onClose: { renameSpeaker = nil }) {
            VStack(alignment: .leading, spacing: 0) {
                Text("Name this speaker")
                    .font(WZFont.display(20)).foregroundStyle(t.text)
                    .padding(.bottom, 8)
                Text("Shown instead of the generic label, everywhere this conversation appears.")
                    .font(WZFont.ui(13.5)).foregroundStyle(t.muted).lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, 14)
                if !quotes.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("WHAT THEY SAID")
                            .font(WZFont.mono(10)).tracking(1.2).foregroundStyle(t.faint)
                        ForEach(Array(quotes.enumerated()), id: \.offset) { _, seg in
                            HStack(alignment: .top, spacing: 9) {
                                Circle().fill(color).frame(width: 7, height: 7).padding(.top, 5)
                                Text(seg.text)
                                    .font(WZFont.ui(13)).foregroundStyle(t.text).lineSpacing(3)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            .padding(.horizontal, 12).padding(.vertical, 9)
                            .background(t.surfaceUp, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(t.lineSoft, lineWidth: 1))
                        }
                    }
                    .padding(.bottom, 16)
                }
                TextField("Name, nickname, role…", text: $renameText)
                    .font(WZFont.ui(15)).foregroundStyle(t.text)
                    .padding(.horizontal, 14).padding(.vertical, 13)
                    .background(t.surfaceUp, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(t.line, lineWidth: 1))
                    .padding(.bottom, 10)
                if !renameSuggestions.isEmpty {
                    FlowLayout(spacing: 6) {
                        ForEach(renameSuggestions, id: \.self) { name in
                            renameSuggestionChip(name)
                        }
                    }
                    .padding(.bottom, 14)
                }
                GradButton(title: "Save", icon: "check", iconSize: 16) { commitRename() }
                    .padding(.bottom, 10)
                GhostButton(title: "Cancel") { renameSpeaker = nil }
            }
        }
    }

    // "Speakers need the cloud" — a bottom sheet mirroring renameSheet's structure and the
    // solid-red destructive button from StorageView's EraseSheet, per mob-screens.jsx:331-339.
    private var confirmPlainEngineSheet: some View {
        BottomSheet(onClose: { confirmPlainEngine = nil }) {
            VStack(alignment: .leading, spacing: 0) {
                Text("Speakers need the cloud")
                    .font(WZFont.display(20)).foregroundStyle(t.text)
                    .padding(.bottom, 10)
                Text("Speaker detection needs a diarizing cloud engine (ElevenLabs, Deepgram, or AssemblyAI) — retranscribing with \(confirmPlainEngine.map(engineName) ?? "another engine") produces plain text and removes the speaker labels.")
                    .font(WZFont.ui(14)).foregroundStyle(t.muted).lineSpacing(4)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, 20)
                Button {
                    if let engine = confirmPlainEngine { retranscribe(engine) }
                    confirmPlainEngine = nil
                } label: {
                    Text("Retranscribe anyway")
                        .font(WZFont.ui(15, .semibold))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 13)
                        .padding(.horizontal, 20)
                        .background(t.red, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                .buttonStyle(.plain)
                .padding(.bottom, 10)

                GhostButton(title: "Cancel") { confirmPlainEngine = nil }
            }
        }
    }

    private func renameSuggestionChip(_ name: String) -> some View {
        let selected = renameText == name
        return Button { renameText = name } label: {
            Text(name)
                .font(WZFont.ui(12, .semibold))
                .foregroundStyle(selected ? t.accentLite : t.muted)
                .padding(.horizontal, 12).padding(.vertical, 6)
                .background(selected ? t.accent.opacity(0.16) : t.surfaceUp, in: Capsule())
                .overlay(Capsule().stroke(selected ? t.hair : t.line, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }

    // Ask the chat LLM to infer names from the conversation itself (introductions, being
    // addressed by name). Same gating as Rewrite: consent sheet first, then Settings for
    // the missing key. Guesses never overwrite names the user typed.
    private func guessNames() {
        let client = settings.makeChatClient()
        guard client.isConfigured else {
            if !settings.settings.cloudConsentGranted { showConsent = true } else { openSettings() }
            return
        }
        guessingNames = true
        let prompt = SpeakerNameGuess.prompt(segments: segments)
        let known = SpeakerSegmentBuilder.speakerOrder(segments)
        Task {
            defer { guessingNames = false }
            do {
                let raw = try await client.complete(
                    messages: [ChatMessage(role: "user", content: prompt)],
                    model: settings.settings.chatModel, temperature: 0)
                let guessed = SpeakerNameGuess.parse(raw, knownSpeakers: known)
                let merged = guessed.merging(speakerNames) { _, manual in manual }
                if merged == speakerNames {
                    toast("No names revealed in the conversation")
                } else {
                    recordings.setSpeakerNames(merged, for: r)
                    toast("Named \(merged.count) speaker\(merged.count == 1 ? "" : "s")")
                }
            } catch {
                toast("Couldn’t name speakers")
            }
        }
    }

    // MARK: - Cards

    private var processingCard: some View {
        HStack(spacing: 11) {
            ProgressView().tint(t.accent)
            Text("Rewriting…").font(WZFont.ui(14)).foregroundStyle(t.muted)
            Spacer(minLength: 0)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(t.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(t.line, lineWidth: 1))
    }

    private func renderCard(_ text: String) -> some View {
        let name = presets.presets.first { $0.id == renderPresetID }?.name
            ?? (renderPresetID == "custom" ? "Custom" : "Rewrite")
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                SectionLabel(text: name)
                Spacer(minLength: 0)
                PrivacyBadge(mode: .cloud, small: true)
            }
            Text(text)
                .font(WZFont.ui(16)).foregroundStyle(t.text).lineSpacing(5)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            AINoticeLabel(engine: nil)   // stored summaries/rewrites carry no engine record; naming the CURRENTLY configured engine could misattribute older output
            HStack(spacing: 9) {
                GhostButton(title: "Copy", icon: "copy") { copy(text) }
                shareButton(text)
            }
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(t.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(t.line, lineWidth: 1))
    }

    // MARK: - Shared actions

    private func copy(_ text: String) {
#if canImport(UIKit)
        UIPasteboard.general.string = text
        UINotificationFeedbackGenerator().notificationOccurred(.success)
#elseif canImport(AppKit)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
#endif
        toast("Copied!")
    }

    private func shareButton(_ text: String) -> some View {
        ShareLink(item: text) {
            HStack(spacing: 8) {
                WIcon("share", size: 16)
                // Same scale-down guard as GhostButton — this sits in the same equal-width row.
                Text("Share").lineLimit(1).minimumScaleFactor(0.75)
            }
            .font(WZFont.ui(14, .semibold)).foregroundStyle(t.text)
            .frame(maxWidth: .infinity).padding(.vertical, 12).padding(.horizontal, 18)
            .background(t.surfaceUp, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(t.line, lineWidth: 1))
        }
    }

    // Reassign the recording's category. Selecting a category writes it back to the store so
    // the Home list + filter row reflect the change immediately.
    private var categoryMenu: some View {
        Menu {
            ForEach(WZCategories.all(with: settings.settings)) { cat in
                Button {
                    categoryId = cat.id
                    recordings.setCategory(cat.id, for: r)
#if canImport(UIKit)
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
#endif
                } label: {
                    Label(cat.label, systemImage: WZIcon.symbol(cat.icon))
                    if cat.id == categoryId { Image(systemName: "checkmark") }
                }
            }
        } label: {
            let c = category.hue(t)
            HStack(spacing: 5) {
                WIcon(category.icon, size: 10.5)
                Text(category.label)
                WIcon("chevD", size: 9)
            }
            .font(WZFont.mono(10, .semibold))
            .foregroundStyle(c)
            .padding(.horizontal, 9).padding(.vertical, 4)
            .background(c.opacity(t.dark ? 0.14 : 0.10), in: Capsule())
            .overlay(Capsule().stroke(c.opacity(t.dark ? 0.28 : 0.24), lineWidth: 1))
        }
    }
}

// MARK: - Rewrite preset picker
// Bottom sheet: pick a saved preset OR write a one-off instruction. Styled like CloudConsentSheet.
// Presets are passed in (not read from the environment) so the sheet renders regardless of
// environmentObject propagation. The custom instruction runs as a transient (unsaved) preset — to
// keep it, the user saves a template in Settings instead.
private struct RewriteSheet: View {
    @Environment(\.wz) private var t
    let presets: [RewritePreset]
    var onPick: (RewritePreset) -> Void
    var onClose: () -> Void

    // A one-off instruction the user types here; runs without being saved as a preset.
    @State private var customPrompt: String = ""

    private var canRunCustom: Bool {
        !customPrompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Rewrite with…").font(WZFont.display(20)).foregroundStyle(t.text)
                Spacer()
                Button(action: onClose) {
                    WIcon("x", size: 16).foregroundStyle(t.muted)
                        .frame(width: 34, height: 34)
                        .background(t.surfaceUp, in: Circle())
                }
                .buttonStyle(.plain)
            }
            .padding(.bottom, 6)

            Text("Reformat this transcript with AI. Your text is sent to the cloud model.")
                .font(WZFont.ui(13)).foregroundStyle(t.muted).lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, 16)

            ScrollView(showsIndicators: false) {
                VStack(alignment: .leading, spacing: 16) {
                    VStack(spacing: 0) {
                        ForEach(Array(presets.enumerated()), id: \.element.id) { idx, p in
                            SettRow(icon: p.icon, label: p.name,
                                    sub: p.isMeta ? "Build a new template from your voice" : nil,
                                    last: idx == presets.count - 1,
                                    onTap: { onPick(p) },
                                    iconSize: 16, chevronSize: 16)
                        }
                    }
                    .padding(.horizontal, 16)
                    .background(t.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(t.line, lineWidth: 1))

                    customSection
                }
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(t.bg.ignoresSafeArea())
    }

    // A free-text instruction field + run button, for a rewrite you don't want to save as a preset.
    private var customSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionLabel(text: "Or write your own").padding(.leading, 4).padding(.bottom, 7)
            TextEditor(text: $customPrompt)
                .font(WZFont.mono(13))
                .scrollContentBackground(.hidden)
                .frame(minHeight: 96, maxHeight: 200)
                #if os(iOS)
                .textInputAutocapitalization(.sentences)
                #endif
                .padding(.horizontal, 9).padding(.vertical, 6)
                .background(t.surfaceUp, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(t.line, lineWidth: 1))
                .overlay(alignment: .topLeading) {
                    if customPrompt.isEmpty {
                        Text("Rewrite this as formal meeting minutes…")
                            .font(WZFont.mono(13)).foregroundStyle(t.faint)
                            .padding(.horizontal, 14).padding(.vertical, 14)
                            .allowsHitTesting(false)
                    }
                }
                .padding(.bottom, 7)
            Text("A one-off instruction. It isn’t saved — add a template in Settings to keep it.")
                .font(WZFont.mono(11)).foregroundStyle(t.faint)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, 12)
            GradButton(title: "Rewrite with this", icon: "spark",
                       action: canRunCustom ? runCustom : {})
                .opacity(canRunCustom ? 1 : 0.5)
                .allowsHitTesting(canRunCustom)
        }
    }

    private func runCustom() {
        let prompt = customPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !prompt.isEmpty else { return }
        // Transient preset — stable "custom" id (not persisted), never a seed, never meta, so it
        // flows through the normal rewrite path.
        onPick(RewritePreset(id: "custom", name: "Custom", prompt: prompt, icon: "spark"))
    }
}


// MARK: - Audio playback

// Minimal real player over the kept clip: play/pause circle, live progress, elapsed/total.
// AVAudioPlayer + a 0.25s tick; the session flips to .playback only while playing.
@MainActor
final class PlaybackController: NSObject, ObservableObject, AVAudioPlayerDelegate {
    @Published var isPlaying = false
    @Published var progress: Double = 0   // 0…1
    @Published var current: TimeInterval = 0
    @Published var duration: TimeInterval = 0
    private var player: AVAudioPlayer?
    private var timer: Timer?

    func toggle(url: URL) {
        if isPlaying { pause(); return }
        if player?.url != url {
            player = try? AVAudioPlayer(contentsOf: url)
            player?.delegate = self
            duration = player?.duration ?? 0
        }
#if canImport(UIKit)
        try? AVAudioSession.sharedInstance().setCategory(.playback)
        try? AVAudioSession.sharedInstance().setActive(true)
#endif
        player?.play()
        isPlaying = true
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in self?.tick() }
        }
    }

    private func tick() {
        guard let player else { return }
        current = player.currentTime
        duration = player.duration
        progress = duration > 0 ? current / duration : 0
    }

    func pause() {
        player?.pause()
        isPlaying = false
        timer?.invalidate()
    }

    func stopAndReset() {
        pause()
        player = nil
        progress = 0; current = 0; duration = 0
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in
            self.isPlaying = false
            self.progress = 1
            self.current = self.duration
            self.timer?.invalidate()
        }
    }
}

extension DetailView {
    private static func clock(_ t: TimeInterval) -> String {
        String(format: "%d:%02d", Int(t) / 60, Int(t) % 60)
    }

    func playerCard(_ url: URL) -> some View {
        HStack(spacing: 12) {
            Button { playback.toggle(url: url) } label: {
                WIcon(playback.isPlaying ? "pause" : "play", size: 15, weight: .semibold)
                    .foregroundStyle(t.primaryInk)
                    .frame(width: 38, height: 38)
                    .background(t.primary, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(playback.isPlaying ? "Pause" : "Play recording")
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(t.surfaceUp).frame(height: 4)
                    Capsule().fill(t.accent)
                        .frame(width: max(0, geo.size.width * playback.progress), height: 4)
                }
                .frame(maxHeight: .infinity)
            }
            .frame(height: 38)
            Text("\(Self.clock(playback.current)) / \(Self.clock(playback.duration > 0 ? playback.duration : (source?.duration ?? 0)))")
                .font(WZFont.mono(11)).foregroundStyle(t.faint).monospacedDigit()
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(t.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(t.line, lineWidth: 1))
        .onDisappear { playback.stopAndReset() }
    }
}
