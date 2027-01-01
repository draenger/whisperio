import Foundation
import Combine
import os
import SwiftData
import WhisperioKit
import WidgetKit

// Persisted daily digests (the journal). Prefers the SwiftData + CloudKit-backed
// DigestSyncStore (WhisperioKit) so the journal follows the user across devices; falls back to
// the legacy journal.json file in Documents when the CloudKit container can't be built (e.g. no
// iCloud account, or a pre-iOS-17 host). Mirrors RecordingsStore's sync-or-JSON wrapper shape.
// The class name + @MainActor ObservableObject surface are unchanged, so every
// @EnvironmentObject consumer (AppShell, JournalView, DigestDayView, GitHubSyncView) stays
// untouched. The store owns orchestration only — grouping is the pure Kit logic, the network
// lives in the ChatLLM.
@MainActor
final class DigestStore: ObservableObject {
    @Published private(set) var digests: [DailyDigest] = []

    // True while the CloudKit-backed store is actively importing/exporting. Forwarded from the
    // synced store's own `isSyncing`; always false for the JSON backend.
    @Published private(set) var isSyncing = false

    // Whether the live journal is iCloud-backed (SwiftData + CloudKit). False for the JSON
    // fallback.
    @Published private(set) var isCloudBacked = false

    // Last local CloudKit/SwiftData error reported by the live store. Nil for JSON fallback.
    @Published private(set) var lastErrorMessage: String?
    @Published private(set) var lastImportAt: Date?
    @Published private(set) var lastExportAt: Date?

    // True when the user's storage choice is iCloud but the live journal isn't CloudKit-backed
    // — the device fell back to local-only (no account at launch, or container init failed) and
    // is pinned there for the process's lifetime (the ModelConfiguration is fixed at init; see
    // the NOTE on DigestSyncStore.init). Mirrors RecordingsStore.iCloudResumeAvailable so the
    // Settings banner can offer the same one-tap "Resume iCloud sync" for the journal.
    @Published private(set) var iCloudResumeAvailable = false

    // Exactly one backend is live for the process. `.sync` delegates to the synced store and
    // mirrors its published digests; `.json` keeps the original file-backed behaviour.
    private enum Backend {
        case sync(DigestSyncStore)
        case json(URL)
    }
    private var backend: Backend

    // Keeps our published properties in step with the synced store's own @Published values.
    private var syncCancellable: AnyCancellable?
    private var syncStateCancellable: AnyCancellable?
    private var syncErrorCancellable: AnyCancellable?
    private var syncImportCancellable: AnyCancellable?
    private var syncExportCancellable: AnyCancellable?

    // Retained token for the iCloud account-availability observer (see `observeICloudAvailability`).
    // Kept for the store's lifetime, same as `RecordingsStore.ubiquityObserver`.
    private var ubiquityObserver: NSObjectProtocol?
    // Guards `attemptICloudResumeIfNeeded()` against re-entrancy: the ubiquity notification can
    // fire more than once in quick succession, and a migration is already in flight the moment
    // it's kicked off (before `isCloudBacked` flips), so this is the only signal that stops a
    // second call from racing the first and double-migrating the journal.
    private var resumeInFlight = false

    // Once/day backfill guard — the day key we last ran auto-journaling for (so a foreground burst
    // doesn't re-run it). Stored in UserDefaults; nil means "never run".
    private static let backfillKey = "whisperio.digest.lastBackfillDay.v1"

    init() {
        // iOS 17+ (the app's deployment floor) with a reachable container → synced store, which
        // also runs the one-time journal.json → SwiftData migration on init. Any init failure
        // (missing container, no iCloud) drops to the JSON fallback so the journal is never lost.
        if #available(iOS 17, macOS 14, *) {
            do {
                let store = try DigestSyncStore()
                backend = .sync(store)
                attach(syncStore: store)
                observeICloudAvailability()
                observeDeletedNotes()
                return
            } catch {
                Self.log.error("DigestSyncStore init failed, falling back to JSON: \(error.localizedDescription)")
            }
        }
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let url = docs.appendingPathComponent("journal.json")
        backend = .json(url)
        isCloudBacked = false
        loadJSON(from: url)
        updateICloudResumeAvailability()
        observeICloudAvailability()
        observeDeletedNotes()
    }

    deinit {
        if let deletedNotesObserver { NotificationCenter.default.removeObserver(deletedNotesObserver) }
        if let ubiquityObserver {
            NotificationCenter.default.removeObserver(ubiquityObserver)
        }
    }

    /// The user's persisted storage choice, decoded straight from the same UserDefaults blob
    /// `RecordingSyncStore` reads (`RecordingSyncStore.settingsDefaultsKey`). Mirrors
    /// `RecordingsStore.persistedStorageMode()` — WhisperioApp has no compile dependency on
    /// `SettingsStore`, so it decodes the blob itself rather than reaching across the module
    /// boundary.
    private static func persistedStorageMode() -> StorageMode {
        guard let data = UserDefaults.standard.data(forKey: RecordingSyncStore.settingsDefaultsKey),
              let s = try? JSONDecoder().decode(WhisperioSettings.self, from: data) else {
            return .iCloud
        }
        return s.storageMode
    }

    /// The user's persisted "What goes into the digest" choice, decoded the same way
    /// `persistedStorageMode()` reads storage mode. Lets `backfillIfNeeded` — the unattended
    /// foreground backfill, which has no UI to ask per-day questions — honor the live setting
    /// without WhisperioApp threading it through its one call site (AppShell's foreground hook).
    private static func persistedDigestSourceMode() -> DigestSourceMode {
        guard let data = UserDefaults.standard.data(forKey: RecordingSyncStore.settingsDefaultsKey),
              let s = try? JSONDecoder().decode(WhisperioSettings.self, from: data) else {
            return .all
        }
        return s.digestSourceMode
    }

    /// The user's persisted "Auto-categorize" choice (Content → Categorize), decoded the same way
    /// `persistedDigestSourceMode()` reads its setting. Lets `backfillIfNeeded` honor the live
    /// flag without threading it through its one call site. Defaults to `true` (today's shipped
    /// behavior — every uncategorized note gets classified) so existing users see no change until
    /// they explicitly turn it off.
    private static func persistedAutoCategorize() -> Bool {
        guard let data = UserDefaults.standard.data(forKey: RecordingSyncStore.settingsDefaultsKey),
              let s = try? JSONDecoder().decode(WhisperioSettings.self, from: data) else {
            return true
        }
        return s.autoCategorize
    }

    private func updateICloudResumeAvailability() {
        iCloudResumeAvailable = RecordingSync.iCloudResumeMismatch(
            storageMode: Self.persistedStorageMode(),
            isCloudBacked: isCloudBacked
        )
    }

    /// Watches for the iCloud account identity changing — in particular, becoming available
    /// again after being absent, which is exactly the moment a device that fell back to
    /// local-only at launch can resume syncing without waiting for the user to stumble onto the
    /// manual "Move library to iCloud" toggle. Mirrors `RecordingsStore.observeICloudAvailability`.
    private func observeICloudAvailability() {
        // The observer delivers on the main queue, so — mirroring
        // `RecordingsStore.observeICloudAvailability` — we hop to the MainActor via
        // `assumeIsolated` rather than a `Task` hop.
        ubiquityObserver = NotificationCenter.default.addObserver(
            forName: .NSUbiquityIdentityDidChange,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.attemptICloudResumeIfNeeded()
            }
        }
    }

    @MainActor
    private func attemptICloudResumeIfNeeded() {
        updateICloudResumeAvailability()
        guard iCloudResumeAvailable, !resumeInFlight else { return }
        guard FileManager.default.ubiquityIdentityToken != nil else { return }
        resumeInFlight = true
        // The migration below now does its actual blocking work (CloudKit container stand-up)
        // off the main actor via `Task.detached`, so it has to be awaited from a `Task` here
        // rather than called synchronously — this closure itself stays synchronous because it's
        // invoked straight from `MainActor.assumeIsolated` in the notification observer above.
        Task { @MainActor in
            do {
                try await migrateCurrentLibraryToCloud()
            } catch {
                Self.log.error("Auto-resume iCloud sync failed: \(error.localizedDescription)")
            }
            resumeInFlight = false
            updateICloudResumeAvailability()
        }
    }

    /// Promote the current journal into the iCloud-backed SwiftData store and switch the live
    /// backend over immediately. Callers typically pair this with `settings.storageMode = .iCloud`
    /// (and, for the Home library, `RecordingsStore.migrateCurrentLibraryToCloud()` alongside it).
    /// The caller chooses whether to surface success/failure to the user.
    ///
    /// `async` because standing up the CloudKit container (`DigestSyncStore.buildContainer`) is
    /// genuine blocking I/O — schema registration plus a zone/subscription bootstrap — that would
    /// otherwise run atomically on the main thread for the whole migration. It's built in a
    /// `Task.detached` and only the (cheap) wrapping of the finished container back into a
    /// `DigestSyncStore` happens on the MainActor.
    @MainActor
    func migrateCurrentLibraryToCloud() async throws {
        guard #available(iOS 17, macOS 14, *) else { return }
        // Same on-disk file the convenience init opens (`DigestSync.storeURL()`), not the
        // unnamed-config default — otherwise this migration would collide with
        // `RecordingSyncStore`'s cache file on the shared `default.store` path.
        let url = try DigestSync.storeURL()
        let containerID = RecordingSyncStore.cloudKitContainerID
        let container = try await Task.detached(priority: .userInitiated) {
            let cloudConfig = ModelConfiguration(url: url, cloudKitDatabase: .private(containerID))
            return try DigestSyncStore.buildContainer(configuration: cloudConfig)
        }.value
        let cloudConfig = ModelConfiguration(url: url, cloudKitDatabase: .private(containerID))
        let cloudStore = DigestSyncStore(container: container, configuration: cloudConfig, isCloudBacked: true)
        // Carry each digest's real last-write time (not "now") into the upsert — `upsert`
        // defaults `modifiedAt` to the current instant, which would stamp every migrated digest
        // as freshly written and let a week-old local entry win last-writer-wins over a genuinely
        // newer copy already synced down from another device (e.g. an iPad that summarized today
        // while this device was offline). `DigestSync.lastWriteAt` is the same real-timestamp
        // source `DigestSyncStore.migrateLegacyJSONIfNeeded` already uses for the JSON migration.
        for digest in digests {
            cloudStore.upsert(digest, modifiedAt: DigestSync.lastWriteAt(for: digest))
        }
        backend = .sync(cloudStore)
        attach(syncStore: cloudStore)
    }

    @available(iOS 17, macOS 14, *)
    private func attach(syncStore: DigestSyncStore) {
        syncCancellable = nil
        syncStateCancellable = nil
        syncErrorCancellable = nil
        syncImportCancellable = nil
        syncExportCancellable = nil
        isCloudBacked = syncStore.isCloudBacked
        digests = syncStore.digests
        isSyncing = syncStore.isSyncing
        lastErrorMessage = syncStore.lastErrorMessage
        lastImportAt = syncStore.lastImportAt
        lastExportAt = syncStore.lastExportAt
        syncCancellable = syncStore.$digests.sink { [weak self] in self?.digests = $0 }
        syncStateCancellable = syncStore.$isSyncing.sink { [weak self] in self?.isSyncing = $0 }
        syncErrorCancellable = syncStore.$lastErrorMessage.sink { [weak self] in self?.lastErrorMessage = $0 }
        syncImportCancellable = syncStore.$lastImportAt.sink { [weak self] in self?.lastImportAt = $0 }
        syncExportCancellable = syncStore.$lastExportAt.sink { [weak self] in self?.lastExportAt = $0 }
        updateICloudResumeAvailability()
    }

    /// Re-read the local CloudKit-backed snapshot (does not force a network pull — see
    /// `DigestSyncStore.requestRefresh()`). No-op for the JSON fallback, which has no cloud peer
    /// to refresh from. Mirrors `RecordingsStore.requestCloudRefresh()`.
    func requestCloudRefresh() {
        switch backend {
        case .sync(let store):
            store.requestRefresh()
        case .json:
            break
        }
    }

    /// The cached digest for a day key (YYYY-MM-DD), if one has been generated.
    func digest(for dayKey: String) -> DailyDigest? {
        digests.first { $0.id == dayKey }
    }

    // MARK: - Generation

    /// Generate (or regenerate) the digest for `day`. Orchestration: bucket the day's recordings,
    /// classify the still-uncategorized ones through the chat client and write each match back via
    /// RecordingsStore.setCategory (so the user can still correct it), group by category, then build
    /// the summary. Classification is best-effort (a failed/parsed-empty reply just leaves notes
    /// uncategorized — never mis-filed); the grouped digest is cached before the summary call so a
    /// summary failure still persists the day's structure. Throws only on the summary call so the
    /// caller can surface it. Assumes `client.isConfigured` — callers gate on cloud consent + key.
    ///
    /// - Parameters:
    ///   - sourceMode: which capture sources count for this day (Settings → Journaling → "What
    ///     goes into the digest"). `.all` includes every completed note (unchanged default
    ///     behavior); `.appOnly` drops keyboard/Watch/trigger-sourced notes via
    ///     `DigestGrouping.isAppSource`; `.manual` filters by `allowedSources` instead.
    ///   - allowedSources: only consulted when `sourceMode == .manual` — the exact raw `source`
    ///     values (nil included) the caller picked for this day, e.g. from `DigestDayView`'s
    ///     source-picker sheet. `nil` (the default) means "no restriction" — every source counts,
    ///     which is also the correct behavior for a day with only one real source (ruling: skip
    ///     the picker sheet when there's nothing to choose between).
    ///   - autoCategorize: Settings → Content → Categorize's "Auto-categorize" toggle. `true`
    ///     (the default) keeps today's shipped behavior — every uncategorized note in the day is
    ///     classified via `client` before grouping. `false` honestly skips that LLM call entirely:
    ///     notes are grouped by whatever category they already carry (their existing assignment,
    ///     or the default "Uncategorized" bucket) with no classification request ever made — never
    ///     a fabricated/mock category.
    func generate(
        for day: Date,
        recordings: RecordingsStore,
        categories: [WZCategory],
        using client: ChatLLM,
        model: String,
        promptConfig: DigestPromptConfig = .default,
        sourceMode: DigestSourceMode = .all,
        allowedSources: Set<String?>? = nil,
        autoCategorize: Bool = true
    ) async throws {
        let calendar = Calendar.current
        let dayKey = DigestGrouping.dayKey(for: day, calendar: calendar)
        let order = categories.map(\.id)

        func matchesSourceMode(_ source: String?) -> Bool {
            switch sourceMode {
            case .all: return true
            case .appOnly: return DigestGrouping.isAppSource(source)
            case .manual:
                guard let allowedSources else { return true }
                return allowedSources.contains(source)
            }
        }

        // Only completed recordings with real text — whose capture source is allowed under
        // `sourceMode` — take part in the digest.
        func dayRecordings() -> [Recording] {
            recordings.items.filter {
                $0.status == .completed
                    && !($0.transcription ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    && DigestGrouping.dayKey(for: $0.timestamp, calendar: calendar) == dayKey
                    && matchesSourceMode($0.source)
            }
        }

        // 1) Classify the day's uncategorized notes and persist each confident match back through
        // the store. Best-effort: a thrown/empty classification leaves them uncategorized.
        // Skipped entirely (no LLM call, honest) when the user has turned Auto-categorize off.
        if autoCategorize {
            let uncategorized = DigestGrouping.uncategorized(dayRecordings())
            if !uncategorized.isEmpty {
                let notes = uncategorized.map { (id: $0.id, text: $0.transcription ?? "") }
                let labels = categories.map { (id: $0.id, label: $0.label) }
                if let map = try? await client.classify(notes: notes, categories: labels,
                                                         model: model, promptConfig: promptConfig) {
                    for rec in uncategorized {
                        if let categoryID = map[rec.id] {
                            recordings.setCategory(categoryID, for: DemoRecording(rec))
                        }
                    }
                }
            }
        }

        // 2) Group the (now re-classified) day by category, preserving the passed-in order.
        let dayRecs = dayRecordings()
        let byID = Dictionary(dayRecs.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let groups = DigestGrouping.groupByCategory(dayRecs, order: order)

        // 3) Cache the grouped digest (keeping any prior summary until the new one lands) so the
        // day's structure + category writes survive even if the summary call fails below.
        let prior = digest(for: dayKey)
        let priorSummary = prior?.summary
        upsert(DailyDigest(id: dayKey, date: day,
                           recordingIDs: dayRecs.map(\.id),
                           groups: prior?.summaryIsFromNotes == true ? groups.withSummaryFromNotes : groups,
                           summary: priorSummary,
                           summaryGeneratedAt: digest(for: dayKey)?.summaryGeneratedAt))
        guard !groups.isEmpty else { return }

        // 4) Build + cache the summary (one batched call). Notes keep their source language.
        let promptGroups: [(label: String, notes: [String])] = groups.map { group in
            let label = categories.first { $0.id == group.categoryID }?.label ?? "Uncategorized"
            let notes = group.recordingIDs.compactMap { byID[$0]?.transcription }
            return (label: label, notes: notes)
        }
        let summary = try await client.summarize(
            day: day, groups: promptGroups, locale: Locale.current.identifier,
            model: model, promptConfig: promptConfig)
        // The text repeats a note that was deleted while the model was writing.
        let left = Set(recordings.items.map(\.id))
        guard dayRecs.allSatisfy({ left.contains($0.id) }) else { throw CancellationError() }
        upsert(DailyDigest(id: dayKey, date: day,
                           recordingIDs: dayRecs.map(\.id), groups: groups.withSummaryFromNotes,
                           summary: summary, summaryGeneratedAt: Date()), viaCloud: true)
    }

    /// Auto-journaling backfill: once per calendar day, summarize the last `window` prior days that
    /// have notes but no summary yet. No-op when the client isn't configured. Best-effort — a failed
    /// day is skipped and retried on the next day's run.
    ///
    /// Reads the user's "What goes into the digest" choice straight from persisted settings
    /// (`persistedDigestSourceMode()`, mirroring `persistedStorageMode()`) rather than taking it as
    /// a parameter — this is a background hook with a single, settings-agnostic call site
    /// (AppShell's foreground `runAutoJournaling`), so reading live is both simpler and always
    /// current. `.manual` mode has no per-day picker to ask in the background — per the design's
    /// own copy ("Nothing is auto-included — each day you tick..."), backfill honestly stays a
    /// no-op rather than guessing which sources the user would have picked.
    func backfillIfNeeded(
        recordings: RecordingsStore,
        categories: [WZCategory],
        using client: ChatLLM,
        model: String,
        promptConfig: DigestPromptConfig = .default,
        window: Int = 7
    ) async {
        guard client.isConfigured else { return }
        let sourceMode = Self.persistedDigestSourceMode()
        guard sourceMode != .manual else { return }
        let autoCategorize = Self.persistedAutoCategorize()
        let calendar = Calendar.current
        let todayKey = DigestGrouping.dayKey(for: Date(), calendar: calendar)
        // Once/day: bail if we already ran today.
        if UserDefaults.standard.string(forKey: Self.backfillKey) == todayKey { return }

        for back in 1...window {
            guard let day = calendar.date(byAdding: .day, value: -back, to: Date()) else { continue }
            let dayKey = DigestGrouping.dayKey(for: day, calendar: calendar)
            // Skip days already summarized.
            if digest(for: dayKey)?.summary != nil { continue }
            // Skip empty days — nothing to journal.
            let hasNotes = recordings.items.contains {
                $0.status == .completed
                    && DigestGrouping.dayKey(for: $0.timestamp, calendar: calendar) == dayKey
            }
            guard hasNotes else { continue }
            try? await generate(for: day, recordings: recordings,
                                categories: categories, using: client, model: model,
                                promptConfig: promptConfig, sourceMode: sourceMode,
                                autoCategorize: autoCategorize)
        }

        // Mark today's run complete only after the loop finishes, so an interrupted run
        // (process killed/suspended mid-loop) retries the remaining days instead of being
        // silently skipped for up to `window` days.
        UserDefaults.standard.set(todayKey, forKey: Self.backfillKey)
    }

    /// Erase every daily summary (both backends). Used by Storage & data → Erase all data. False when
    /// something could not be erased.
    func eraseAll() -> Bool {
        undecided = []
        PendingDeletions.digests.remove(PendingDeletions.digests.ids)
        var complete = true
        switch backend {
        case .sync(let store):
            complete = store.eraseAll()
        case .json:
            digests = []
            if let url = try? DigestSync.storeURL(), FileManager.default.fileExists(atPath: url.path) { complete = false }
        }
        clearWidgetSummary()
        return LegacyCopies.erase(at: Self.legacyURL) && complete
    }

    // MARK: - Deleted notes

    /// Days whose text may repeat a deleted note, or may be the user's own page: an older version did
    /// not write down which. Without the note already; `DeletionCare` asks.
    @Published private(set) var undecided: [DailyDigest] = []
    private var deletedNotesObserver: NSObjectProtocol?

    private static var legacyURL: URL {
        FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("journal.json")
    }

    private func observeDeletedNotes() {
        deletedNotesObserver = NotificationCenter.default.addObserver(
            forName: .whisperioNotesDeleted, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.forgetDeletedNotes() }
        }
        forgetDeletedNotes()   // deleted while this store did not exist, or asked about and not answered
    }

    private func forgetDeletedNotes() {
        let ids = PendingDeletions.digests.ids
        guard !ids.isEmpty else { return }
        if case .sync(let store) = backend, !store.hasLoaded { return }
        var open: [DailyDigest] = []
        for day in digests {
            switch day.afterDeleting(ids) {
            case .unchanged: break
            case .ask(let rest): open.append(rest)
            case let change: apply(change, to: day)
            }
        }
        undecided = open
        if open.isEmpty { PendingDeletions.digests.remove(ids) }
    }

    /// The answer about the days in `undecided`.
    func answerUndecided(deleteSummaries: Bool) {
        let days = undecided
        undecided = []
        for day in days { apply(deleteSummaries ? day.withoutSummary() : .replace(day), to: day) }
        forgetDeletedNotes()   // clears the list of ids, or asks about a day that came in meanwhile
    }

    private func apply(_ change: DailyDigest.AfterDeletion, to day: DailyDigest) {
        switch change {
        case .unchanged, .ask: return
        case .replace(let rest): upsert(rest)
        case .remove:
            switch backend {
            case .sync(let store): store.delete(day)
            case .json(let url):
                digests.removeAll { $0.id == day.id }
                saveJSON(to: url)
            }
            if day.id == DigestGrouping.dayKey(for: Date(), calendar: Calendar.current) { clearWidgetSummary() }
        }
        if case .sync = backend { _ = LegacyCopies.remove(ids: [day.id], at: Self.legacyURL) }
    }

    private func clearWidgetSummary() {
        SharedStore.updateWidgetSnapshot { snapshot in
            snapshot.digestText = nil
            snapshot.digestNoteCount = 0
            snapshot.digestCategoryCount = 0
            snapshot.digestIsCloud = nil
        }
        WidgetCenter.shared.reloadAllTimelines()
    }

    /// Journal composer (New page): cache a digest assembled outside the classify/summarize
    /// pipeline — a raw stacked page built on-device, or an AI-woven summary the composer already
    /// produced from user-picked notes. Same upsert path as `generate`, minus the orchestration.
    /// `viaCloud` records how the summary was produced (AI cloud model vs on-device raw
    /// stack / manual authoring) so the Today's-digest widget can show an honest privacy glyph.
    func storeComposed(_ digest: DailyDigest, viaCloud: Bool = true) {
        upsert(digest, viaCloud: viaCloud)
    }

    // MARK: - Upsert (routes to whichever backend is live)

    /// `viaCloud` nil = an intermediate/structural write that must NOT change the snapshot's
    /// provenance claim (e.g. generate()'s pre-summary grouping cache).
    private func upsert(_ digest: DailyDigest, viaCloud: Bool? = nil) {
        switch backend {
        case .sync(let store):
            store.upsert(digest)
        case .json(let url):
            upsertJSON(digest)
            saveJSON(to: url)
        }
        refreshWidgetSnapshotIfToday(digest, viaCloud: viaCloud)
    }

    // MARK: - Widget snapshot (digest-owned fields)

    /// Exports the digest-owned slice of the WidgetKit snapshot — real summary text/counts
    /// straight off the digest DigestDayView already renders, not a fabricated blurb. Only
    /// today's digest matters to the "Today's digest" widget, so a write for any other day is a
    /// no-op here. Leaves the recordings fields `RecordingsStore` owns untouched.
    private func refreshWidgetSnapshotIfToday(_ digest: DailyDigest, viaCloud: Bool?) {
        let todayKey = DigestGrouping.dayKey(for: Date(), calendar: Calendar.current)
        guard digest.id == todayKey else { return }
        SharedStore.updateWidgetSnapshot { snapshot in
            snapshot.digestText = digest.summary
            snapshot.digestNoteCount = digest.recordingIDs.count
            snapshot.digestCategoryCount = digest.groups.count
            // Honest provenance: a cleared summary carries no claim at all; an intermediate
            // write (viaCloud nil) leaves whatever true claim is already recorded.
            if digest.summary == nil {
                snapshot.digestIsCloud = nil
            } else if let viaCloud {
                snapshot.digestIsCloud = viaCloud
            }
        }
        WidgetCenter.shared.reloadAllTimelines()
    }

    /// Insert-or-update the local `digests` last-writer-wins on day key. A new day is inserted
    /// then the list re-sorted; an existing day is overwritten in place. Mirrors
    /// `RecordingsStore.upsertJSON` — the JSON fallback has no cross-device peer to race against,
    /// so (unlike the sync backend) every local write always wins.
    private func upsertJSON(_ digest: DailyDigest) {
        if let idx = digests.firstIndex(where: { $0.id == digest.id }) {
            digests[idx] = digest
        } else {
            digests.append(digest)
        }
        digests.sort { $0.id > $1.id }   // newest day first
    }

    // MARK: - JSON fallback

    private static let log = Logger(subsystem: "ai.whisperio", category: "DigestStore")

    private func loadJSON(from fileURL: URL) {
        // Missing file is the normal first-run path — nothing to report.
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return }
        let data: Data
        do {
            data = try Data(contentsOf: fileURL)
        } catch {
            Self.log.error("Failed to read journal.json: \(error.localizedDescription)")
            return
        }
        do {
            digests = try JSONDecoder().decode([DailyDigest].self, from: data)
        } catch {
            // Don't let a truncated write or schema drift silently erase the journal: park the
            // corrupt file aside so the next save() doesn't clobber the only copy.
            Self.log.error("Failed to decode journal.json: \(error.localizedDescription) — backing up corrupt file")
            let backup = fileURL.appendingPathExtension("bak")
            try? FileManager.default.removeItem(at: backup)
            try? FileManager.default.copyItem(at: fileURL, to: backup)
        }
    }

    private func saveJSON(to fileURL: URL) {
        do {
            let data = try JSONEncoder().encode(digests)
            try data.write(to: fileURL, options: [.atomic])
        } catch {
            Self.log.error("Failed to save journal.json: \(error.localizedDescription)")
        }
    }
}
