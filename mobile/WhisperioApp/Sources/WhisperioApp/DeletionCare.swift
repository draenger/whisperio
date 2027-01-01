import SwiftUI
import WhisperioKit

/// What the user is told and asked after notes were deleted, on iPhone, iPad and Mac alike. Nothing
/// here is deleted without an answer.
struct DeletionCare: ViewModifier {
    @Environment(\.scenePhase) private var scenePhase
    @EnvironmentObject private var recordings: RecordingsStore
    @EnvironmentObject private var digests: DigestStore
    @State private var question: RecordingsStore.LeftoverAudio?

    func body(content: Content) -> some View {
        content
            .overlay(alignment: .bottom) {
                if let notice = recordings.deletionNotice { banner(notice) }
            }
            .animation(.easeInOut(duration: 0.2), value: recordings.deletionNotice)
            .alert("Delete the audio too?", isPresented: asking, presenting: question) { q in
                Button("Delete audio", role: .destructive) { recordings.answer(q, delete: true); question = nil }
                Button("Keep", role: .cancel) { recordings.answer(q, delete: false); question = nil }
            } message: { q in
                Text(Self.text(q))
            }
            // On a view of its own: two alerts on one view hide each other.
            .background {
                Color.clear.alert("Delete the day summary too?", isPresented: askingAboutDays) {
                    Button("Delete", role: .destructive) { digests.answerUndecided(deleteSummaries: true) }
                    Button("Keep", role: .cancel) { digests.answerUndecided(deleteSummaries: false) }
                } message: {
                    Text(daysText)
                }
            }
            .onAppear(perform: look)
            .onChange(of: scenePhase) { _, phase in if phase == .active { look() } }
            .onChange(of: recordings.lastImportAt) { _, _ in look() }
    }

    @MainActor private func look() {
        guard scenePhase == .active, question == nil, digests.undecided.isEmpty else { return }
        question = recordings.leftoverAudioToAskAbout()
    }

    // The buttons answer; closing in another way leaves the question for later.
    private var asking: Binding<Bool> {
        Binding(get: { question != nil }, set: { if !$0 { question = nil } })
    }
    private var askingAboutDays: Binding<Bool> {
        Binding(get: { question == nil && !digests.undecided.isEmpty }, set: { _ in })
    }

    @MainActor private var daysText: String {
        let days = digests.undecided
        let which = days.count == 1 ? "The page of \(JournalFormat.dayTitle(days[0].date)) was" : "The pages of \(days.count) days were"
        return "\(which) saved by an older version, and Whisperio can’t tell whether the text was made from the "
            + "deleted note or written by you. If you keep it, it may still repeat what the note said."
    }

    @MainActor private static func text(_ q: RecordingsStore.LeftoverAudio) -> String {
        let count = "\(q.names.count) recording\(q.names.count == 1 ? "" : "s") (\(StorageView.format(q.bytes)))"
        switch q.reason {
        case .goneFromICloud:
            return "Notes disappeared from your iCloud library, for example because they were deleted on another device. "
                + "Their audio is still here: \(count)."
        case .olderVersion:
            return "Older versions of Whisperio deleted a note but left its audio on this device. "
                + "\(count), more than 30 days old, belong to no note."
        }
    }

    private func banner(_ text: String) -> some View {
        Text(text)
            .font(WZFont.ui(13.5, .medium)).foregroundStyle(.white)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 18).padding(.vertical, 11)
            .background(WZTheme.rezmeTheme.elevated, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            .shadow(color: .black.opacity(0.4), radius: 15, y: 12)
            .padding(.horizontal, 16).padding(.bottom, 48)
            .transition(.opacity)
            .allowsHitTesting(false)
    }
}
