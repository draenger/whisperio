import SwiftUI
#if os(iOS)
import UIKit
#endif
import WhisperioKit

/// What the user is told and asked after notes were deleted, on iPhone, iPad and Mac alike. Nothing
/// here is deleted without an answer.
struct DeletionCare: ViewModifier {
    @Environment(\.scenePhase) private var scenePhase
    @EnvironmentObject private var recordings: RecordingsStore
    @EnvironmentObject private var digests: DigestStore
    @EnvironmentObject private var settings: SettingsStore
    @State private var question: RecordingsStore.LeftoverAudio?
    /// How many old notes the schedule is about to delete for the first time on this device.
    @State private var oldNotes: Int?
    @AppStorage("autodelete.agreed.days") private var agreedDays = 0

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
            .background {
                Color.clear.alert("Delete old notes?", isPresented: askingAboutOldNotes, presenting: oldNotes) { _ in
                    Button("Delete", role: .destructive) {
                        agreedDays = settings.settings.autoDeleteAfterDays
                        oldNotes = nil
                        look()
                    }
                    Button("Turn off auto-delete", role: .cancel) {
                        settings.settings.autoDeleteEnabled = false
                        oldNotes = nil
                    }
                } message: { count in
                    Text(oldNotesText(count))
                }
            }
            .onAppear(perform: look)
            .onChange(of: settings.settings.autoDeleteEnabled) { _, on in if !on { agreedDays = 0 } }
            .onChange(of: scenePhase) { _, phase in if phase == .active { look() } }
            .onChange(of: recordings.lastImportAt) { _, _ in look() }
    }

    @MainActor private func look() {
        guard scenePhase == .active, question == nil, oldNotes == nil, digests.undecided.isEmpty else { return }
        deleteOldNotes()
        guard oldNotes == nil, digests.undecided.isEmpty else { return }
        question = recordings.leftoverAudioToAskAbout()
    }

    /// Auto-clean (Storage & data), on every foreground. Off by default.
    @MainActor private func deleteOldNotes() {
        let s = settings.settings
        guard s.autoDeleteEnabled else { return }
        let due = AutoDeleteRule.due(recordings.items, afterDays: s.autoDeleteAfterDays)
        guard !due.isEmpty else { return }
        if AutoDelete.asksFirst, AutoDeleteRule.mustAsk(agreedDays: agreedDays, days: s.autoDeleteAfterDays) {
            oldNotes = due.count
            return
        }
        for r in due { recordings.delete(r, quietly: true) }
    }

    @MainActor private func oldNotesText(_ count: Int) -> String {
        let days = settings.settings.autoDeleteAfterDays
        let notes = count == 1 ? "1 note is" : "\(count) notes are"
        let age = days == 1 ? "1 day" : "\(days) days"
        let others = recordings.isCloudBacked ? ", also from your other devices with iCloud sync" : ""
        return "Auto-delete is on. \(notes) older than \(age) and will be deleted with the audio\(others). "
            + "After that it happens without asking. This can’t be undone."
    }

    // The buttons answer; closing in another way leaves the question for later.
    private var asking: Binding<Bool> {
        Binding(get: { question != nil }, set: { if !$0 { question = nil } })
    }
    private var askingAboutOldNotes: Binding<Bool> {
        Binding(get: { oldNotes != nil }, set: { if !$0 { oldNotes = nil } })
    }
    private var askingAboutDays: Binding<Bool> {
        Binding(get: { question == nil && oldNotes == nil && !digests.undecided.isEmpty }, set: { _ in })
    }

    @MainActor private var daysText: String {
        let days = digests.undecided
        let which = days.count == 1 ? "The page of \(JournalFormat.dayTitle(days[0].date)) was" : "The pages of \(days.count) days were"
        return "\(which) saved by an older version, and Whisperio can’t tell whether the text was made from the "
            + "deleted note or written by you. If you keep it, it may still repeat what the note said."
    }

    @MainActor static func text(_ q: RecordingsStore.LeftoverAudio) -> String {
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

/// Until now the schedule ran on the iPhone only, although iPad and Mac showed the switch. Notes that
/// stayed there for months must not disappear at the first start after the update.
enum AutoDelete {
    @MainActor static var asksFirst: Bool {
        #if os(iOS)
        return UIDevice.current.userInterfaceIdiom != .phone
        #else
        return true
        #endif
    }
}
