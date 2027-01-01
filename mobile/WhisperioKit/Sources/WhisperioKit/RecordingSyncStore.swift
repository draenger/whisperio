import Foundation
import SwiftData
import CoreData
import CloudKit
import os

/// Pure, container-free helpers backing `RecordingSyncStore`. Kept off the `@available`
/// SwiftData surface so the migration/dedup logic stays unit-testable headlessly (no
/// ModelContainer, no CloudKit account required).
public enum RecordingSync {
    /// UserDefaults flag marking the one-time JSON → SwiftData migration as done.
    public static let migratedFlagKey = "migratedV2"

    /// Decode a legacy `recordings.json` blob into value types. Tolerant of a missing or
    /// unreadable file (returns `[]`) so a fresh install migrates to nothing gracefully.
    public static func decodeLegacy(_ data: Data) -> [Recording] {
        (try? JSONDecoder().decode([Recording].self, from: data)) ?? []
    }

    /// Collapse duplicate ids, keeping the first occurrence. CloudKit can't enforce
    /// uniqueness, so the same logical recording may arrive as two rows after a sync; this
    /// makes reads deterministic.
    public static func dedupByID(_ recordings: [Recording]) -> [Recording] {
        var seen = Set<UUID>()
        var out: [Recording] = []
        out.reserveCapacity(recordings.count)
        for r in recordings where seen.insert(r.id).inserted {
            out.append(r)
        }
        return out
    }

    /// True when the user's storage choice is `.iCloud` but the live library backend isn't
    /// CloudKit-backed — the "split history" mismatch where a device fell back to local-only
    /// (e.g. no iCloud account at launch, or CloudKit container init failed) and got pinned
    /// there because the `ModelConfiguration` is fixed for the process's lifetime. Two devices
    /// in this state each keep accumulating recordings nobody else ever sees.
    public static func iCloudResumeMismatch(storageMode: StorageMode, isCloudBacked: Bool) -> Bool {
        storageMode == .iCloud && !isCloudBacked
    }

    /// Resolves (creating if missing) the per-app "Application Support" directory that backs
    /// both `RecordingSyncStore`'s and `DigestSyncStore`'s on-disk SwiftData caches. Shared here
    /// (rather than duplicated per store) so the two stores — and the app's migration call
    /// sites, which must reopen the identical file — can never disagree on where "Application
    /// Support" is. `FileManager` resolves the same well-known directory on both iOS and macOS,
    /// just under a different sandbox container, so no platform branching is needed.
    public static func applicationSupportDirectory() throws -> URL {
        try FileManager.default.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        )
    }

    /// On-disk file explicitly named `Recordings.store`. **Not** what `RecordingSyncStore`'s
    /// convenience init opens day to day — see BUG 1 in that init's doc comment for why it
    /// reverted to SwiftData's anonymous default file (the one build 37 shipped with). This name
    /// lives on for two narrower callers only: (a) `RecordingsStore.migrateCurrentLibraryToCloud()`,
    /// which deliberately opens a FRESH, distinctly-named file when promoting an on-device library
    /// to CloudKit (it copies rows across via `add(_:)`, it doesn't reuse the old file), and (b)
    /// `RecordingSyncStore.recoverMisplacedRecordingsStoreIfNeeded()`, the one-time recovery for
    /// anyone who ran an interim build of this branch that wrote here by mistake.
    public static func storeURL() throws -> URL {
        try applicationSupportDirectory().appendingPathComponent("Recordings.store")
    }

    /// Whether a `NSPersistentCloudKitContainer.eventChangedNotification` originated from THIS
    /// store's own persistent store file, rather than the OTHER SwiftData+CloudKit store sharing
    /// the process (`RecordingSyncStore`'s notifications vs `DigestSyncStore`'s). The notification
    /// is posted with `object: nil` — process-wide — so every observer in the process receives
    /// every container's events. Without this filter (BUG 8), `DigestSyncStore`'s sync events flip
    /// this store's `isSyncing` / `lastImportAt` / `lastExportAt`, and — via
    /// `RecordingsStore`'s import/export sinks — silently drain the recordings pending queue on a
    /// digest-only sync. Pulled out as a pure URL comparison, rather than inlined in the observer
    /// closure, so the filtering decision is unit-testable without a live
    /// `NSPersistentCloudKitContainer`.
    ///
    /// `eventStoreURL` is `nil` when the notification's `object` isn't the
    /// `NSPersistentCloudKitContainer` we expect, or that container reports no store description —
    /// either way we can't prove the event is ours, so it's rejected rather than assumed to be.
    public static func isOwnStoreEvent(ownStoreURL: URL, eventStoreURL: URL?) -> Bool {
        guard let eventStoreURL else { return false }
        return eventStoreURL.standardizedFileURL == ownStoreURL.standardizedFileURL
    }
}

/// SwiftData + CloudKit-backed facade over the recordings history. Exposes the same surface
/// the app already drives against `RecordingsStore` (`items`, `add`, `delete`, `setCategory`,
/// `setRender`) but persists into a private CloudKit database so history follows the user
/// across devices. Reads dedup on `id` because CloudKit can't enforce uniqueness.
@available(iOS 17, macOS 14, *)
@MainActor
public final class RecordingSyncStore: ObservableObject {
    public struct EventLogEntry: Identifiable, Equatable {
        public let id = UUID()
        public let timestamp: Date
        public let kind: String
        public let state: String
        public let detail: String
    }

    /// Current recordings, newest first, deduped on id. Recomputed after every mutation.
    @Published public private(set) var items: [Recording] = []

    /// Whether the rows could be read. Until then an empty list means nothing.
    public private(set) var hasLoaded = false

    /// The database file, to tell a note deleted from it from one that was never in it.
    public var storeName: String { ownStoreURL.lastPathComponent }

    /// True while a CloudKit import/export is in flight (event `endDate == nil`). Drives the
    /// UI sync spinner. Always false for a non-cloud (on-device / in-memory) store.
    @Published public private(set) var isSyncing = false

    /// Whether this store persists into CloudKit (private DB). False for on-device / in-memory
    /// stores. Set once at init; used by the UI to decide whether to show the iCloud badge.
    @Published public private(set) var isCloudBacked: Bool

    /// Last local CloudKit/SwiftData error surfaced by this store. Useful for in-app diagnostics
    /// when sync silently falls back or a save/fetch starts failing.
    @Published public private(set) var lastErrorMessage: String?

    /// Most recent CloudKit sync events, newest first, capped for diagnostics.
    @Published public private(set) var recentEvents: [EventLogEntry] = []

    /// Last successful import/export timestamps. Useful for cross-device comparison.
    @Published public private(set) var lastImportAt: Date?
    @Published public private(set) var lastExportAt: Date?

    private let container: ModelContainer
    private var context: ModelContext { container.mainContext }

    /// This store's own persistent store file, captured from the `ModelConfiguration` before the
    /// `ModelContainer` (and its underlying `NSPersistentCloudKitContainer`) exists. Used to tell
    /// this store's CloudKit sync events apart from `DigestSyncStore`'s in
    /// `observeCloudKitEvents()` — see BUG 8 / `RecordingSync.isOwnStoreEvent(ownStoreURL:eventStoreURL:)`.
    private let ownStoreURL: URL

    /// Retained token for the `NSPersistentCloudKitContainer` event observer. Kept for the
    /// store's lifetime (the store lives as long as the app), so we never remove it.
    private var cloudEventObserver: NSObjectProtocol?

    private static let log = Logger(subsystem: "ai.whisperio", category: "RecordingSyncStore")

    /// The private CloudKit database the schema syncs against. Mirrors the app's iCloud
    /// container id; the entitlement must list the same identifier.
    public static let cloudKitContainerID = "iCloud.ai.whisperio.mobile"

    /// UserDefaults key the app's `SettingsStore` persists the `WhisperioSettings` JSON blob under.
    /// Kept in sync with `SettingsStore.key`; decoded here so the store can honor the user's
    /// on-device / iCloud choice without a compile dependency on the app target.
    public nonisolated static let settingsDefaultsKey = "whisperio.settings.v1"

    /// The user's persisted storage choice, decoded from the settings blob in UserDefaults.
    /// Defaults to `.iCloud` (the shipped behavior) when the blob is absent or undecodable.
    private static func persistedStorageMode() -> StorageMode {
        guard let data = UserDefaults.standard.data(forKey: settingsDefaultsKey),
              let s = try? JSONDecoder().decode(WhisperioSettings.self, from: data) else {
            return .iCloud
        }
        return s.storageMode
    }

    /// The user's persisted sync mode, decoded from the same settings blob. Defaults to
    /// `.automatic` (the shipped push-driven behavior) when the blob is absent or undecodable.
    /// Read fresh on every CloudKit event rather than cached at init, so a mode change the user
    /// makes in Settings takes effect on the very next event — no relaunch required (unlike
    /// `storageMode`, which is pinned to the `ModelConfiguration` at init).
    nonisolated static func persistedSyncMode() -> SyncMode {
        guard let data = UserDefaults.standard.data(forKey: settingsDefaultsKey),
              let s = try? JSONDecoder().decode(WhisperioSettings.self, from: data) else {
            return .automatic
        }
        return s.syncMode
    }

    /// Build the store, honoring the user's storage choice (Settings → Storage). Uses CloudKit
    /// only when the user picked `.iCloud` AND an iCloud account is present; otherwise a plain
    /// on-disk SwiftData store, which never touches CloudKit and so can't fault. The ubiquity
    /// guard means a signed-out device always falls back to local and never crashes.
    ///
    /// NOTE: the SwiftData `ModelContainer` config is fixed at init, so **changing the storage
    /// mode only takes effect on the next launch** — the UI tells the user as much.
    public convenience init() throws {
        let mode = RecordingSyncStore.persistedStorageMode()
        let useCloudKit = (mode == .iCloud)
            && FileManager.default.ubiquityIdentityToken != nil
            // Crash-loop breaker: recent launches died seconds in with CloudKit enabled (the
            // uncatchable PFCloudKitSetupAssistant SIGTRAP), so pin this launch to the local
            // store. `storageMode` is untouched — the mismatch surfaces the existing "Resume
            // iCloud sync" banner (`RecordingSync.iCloudResumeMismatch`) for a manual retry.
            && !LaunchSentinel.blocksCloudThisLaunch()
        // BUG 1 (CONFIRMED, data-loss on upgrade): build 37 shipped `RecordingSyncStore` on
        // SwiftData's anonymous `ModelConfiguration` — no explicit name/url — which SwiftData
        // resolves to a shared `default.store` in Application Support. An interim commit on this
        // branch pointed both the cloud and local configs here at an explicitly-named file
        // instead (`RecordingSync.storeURL()`, i.e. `Recordings.store`), to keep this store's file
        // from colliding with `DigestSyncStore`'s. That collateral rename IS the bug: on upgrade
        // from build 37, `Recordings.store` doesn't exist yet, so SwiftData opens it as a
        // brand-new EMPTY store — and `migrateLegacyJSONIfNeeded()`'s `migratedV2` flag (already
        // set by build 37, since it already ran the JSON migration once) blocks the JSON fallback
        // from ever re-importing into it. The user's whole recording history silently vanishes.
        //
        // Fix: keep using build 37's anonymous default config, exactly as before — this is the
        // one and only file real users' history has ever lived in. This does not reopen the
        // collision the explicit rename was meant to prevent: isolation from `DigestSyncStore` now
        // lives entirely on the OTHER side, since `DigestSyncStore` names ITS OWN file explicitly
        // (`Digests.store`) — the two stores' files stay disjoint regardless of which one uses the
        // anonymous default.
        RecordingSyncStore.recoverMisplacedRecordingsStoreIfNeeded()
        let config = useCloudKit
            ? ModelConfiguration(cloudKitDatabase: .private(RecordingSyncStore.cloudKitContainerID))
            : ModelConfiguration()
        try self.init(configuration: config, isCloudBacked: useCloudKit)
    }

    /// One-time, idempotent safety net for anyone who ran an interim build of this branch, where
    /// an earlier revision of this file (incorrectly) pointed the convenience init's config at
    /// `RecordingSync.storeURL()` (`Recordings.store`) instead of build 37's anonymous default —
    /// see BUG 1 above. Only devs who checked out this branch mid-flight can have a
    /// `Recordings.store`; it does not exist on any build 37 install or fresh one. Fires only when
    /// SwiftData's default file is missing AND `Recordings.store` is present, so it's a no-op for
    /// real build-37 upgraders (who already have the default file) and for fresh installs (who
    /// have neither). Must run BEFORE the `ModelContainer` for the default config is created —
    /// SwiftData creates that file on first open, so afterward "missing" stops being a reliable
    /// signal that recovery is needed.
    private static func recoverMisplacedRecordingsStoreIfNeeded() {
        guard let legacyURL = try? RecordingSync.storeURL() else { return }
        let defaultURL = ModelConfiguration().url
        let fm = FileManager.default
        guard !fm.fileExists(atPath: defaultURL.path), fm.fileExists(atPath: legacyURL.path) else { return }
        // SQLite's WAL mode splits a store across up to three files on disk; only `.store` itself
        // is guaranteed to exist (a fully-checkpointed store has no `-shm`/`-wal` siblings), so
        // each sibling is moved independently and a missing one is simply skipped.
        for suffix in ["", "-shm", "-wal"] {
            let from = URL(fileURLWithPath: legacyURL.path + suffix)
            let to = URL(fileURLWithPath: defaultURL.path + suffix)
            guard fm.fileExists(atPath: from.path) else { continue }
            do {
                try fm.moveItem(at: from, to: to)
            } catch {
                log.error("Recovery move of \(from.lastPathComponent, privacy: .public) to default.store failed: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    /// Builds the `ModelContainer` for a given configuration. Pulled out as a `nonisolated`
    /// static function (rather than inlined in the designated init below) so a caller like
    /// `RecordingsStore.migrateCurrentLibraryToCloud()` can stand up the container — the actual
    /// blocking CloudKit I/O (schema registration + zone/subscription bootstrap) — off the main
    /// actor via `Task.detached`, then hand the finished container to
    /// `init(container:ownStoreURL:isCloudBacked:)`, which does no I/O of its own and is cheap to
    /// run synchronously on the MainActor.
    public nonisolated static func buildContainer(configuration: ModelConfiguration) throws -> ModelContainer {
        try ModelContainer(for: RecordingEntity.self, configurations: configuration)
    }

    /// Convenience init — takes an explicit `ModelConfiguration` so tests can inject an
    /// in-memory, CloudKit-free store. `isCloudBacked` marks whether the config syncs against
    /// CloudKit; when true the store observes sync events to drive `isSyncing`. Builds the
    /// container synchronously on whatever actor the caller is already on — callers that need
    /// the container stand-up off the main thread should call `buildContainer` themselves (inside
    /// `Task.detached`) and use `init(container:ownStoreURL:isCloudBacked:)` instead.
    public convenience init(configuration: ModelConfiguration, isCloudBacked: Bool = false) throws {
        let container = try RecordingSyncStore.buildContainer(configuration: configuration)
        self.init(container: container, ownStoreURL: configuration.url, isCloudBacked: isCloudBacked)
    }

    /// Designated init — wraps an already-built `ModelContainer`. No I/O of its own, so it's safe
    /// to call synchronously on the MainActor even when the container itself was built off-actor.
    public init(container: ModelContainer, ownStoreURL: URL, isCloudBacked: Bool = false) {
        self.isCloudBacked = isCloudBacked
        // Captured from the same URL the container was opened with — see `ownStoreURL`'s doc
        // comment.
        self.ownStoreURL = ownStoreURL.standardizedFileURL
        self.container = container
        migrateLegacyJSONIfNeeded()
        reload()
        if isCloudBacked {
            observeCloudKitEvents()
        }
    }

    /// Observe `NSPersistentCloudKitContainer` sync events so the UI can show a spinner while an
    /// import/export is in flight. SwiftData drives an `NSPersistentCloudKitContainer` under the
    /// hood and posts this notification app-wide; we filter to import/export events and mirror
    /// their in-flight state (`endDate == nil`) onto `isSyncing`. The observer delivers on the
    /// main queue, so we hop to the MainActor to mutate the published property.
    private func observeCloudKitEvents() {
        // Captured by value (not via `self`) so the filter below works even after `self` has
        // been deallocated and the `[weak self]` capture below has gone nil-y — the notification
        // is process-wide, so a store that's already torn down could otherwise still be asked to
        // service someone else's event.
        let ownStoreURL = self.ownStoreURL
        cloudEventObserver = NotificationCenter.default.addObserver(
            forName: NSPersistentCloudKitContainer.eventChangedNotification,
            object: nil,
            queue: .main
        ) { [weak self] note in
            // BUG 8 (CONFIRMED): this notification is posted with `object: nil` — app-wide — so
            // this observer also receives `DigestSyncStore`'s events (and vice versa) since both
            // stores run an `NSPersistentCloudKitContainer` in the same process. Unfiltered, a
            // digest-only sync flips THIS store's `isSyncing`/`lastImportAt`/`lastExportAt`, and —
            // via `RecordingsStore`'s `$lastImportAt`/`$lastExportAt` sinks, which flush the
            // pending queue on every stamp — silently drains the recordings pending queue on a
            // sync event that had nothing to do with recordings. Reject anything that isn't
            // provably from this store's own persistent store file.
            let eventStoreURL = (note.object as? NSPersistentCloudKitContainer)?
                .persistentStoreDescriptions.first?.url
            guard RecordingSync.isOwnStoreEvent(ownStoreURL: ownStoreURL, eventStoreURL: eventStoreURL) else { return }
            guard let event = note.userInfo?[NSPersistentCloudKitContainer.eventNotificationUserInfoKey]
                    as? NSPersistentCloudKitContainer.Event else { return }
            // `.setup` is the one-time zone/subscription bootstrap the push-driven import path
            // depends on; admitted here (not just `.import`/`.export`) so a setup failure is
            // surfaced instead of silently dropped — see `syncEffect(type:succeeded:endDate:error:)`.
            guard event.type == .setup || event.type == .import || event.type == .export else { return }
            let kind = Self.kindLabel(for: event.type)
            let type = event.type
            let endDate = event.endDate
            let succeeded = event.succeeded
            let error = event.error
            let syncing = (endDate == nil)
            MainActor.assumeIsolated {
                self?.isSyncing = syncing
                if let endDate {
                    let state = succeeded ? "succeeded" : "failed"
                    let detail = error?.localizedDescription ?? "done"
                    self?.appendEvent(
                        timestamp: endDate,
                        kind: kind,
                        state: state,
                        detail: detail
                    )
                    switch Self.syncEffect(type: type, succeeded: succeeded, endDate: endDate, error: error) {
                    case .importSucceeded(let endDate):
                        // `lastImportAt` always stamps — it's diagnostic truth (an import DID
                        // land) independent of whether the UI reflects it yet. Only `reload()` —
                        // which republishes `items` — is gated on the live-publish mode: in every
                        // non-automatic mode the row already sits in the local SwiftData store
                        // (iOS put it there; nothing here can stop that), it just isn't surfaced
                        // to `items` until the mode's own nudge (requestRefresh()) asks for it.
                        self?.lastImportAt = endDate
                        if SyncGating.shouldPublishLiveUpdates(RecordingSyncStore.persistedSyncMode()) {
                            self?.reload()
                        }
                    case .exportSucceeded(let endDate):
                        self?.lastExportAt = endDate
                    case .recordError(let message):
                        self?.recordError(message)
                    case .none:
                        break
                    }
                }
            }
        }
    }

    /// Human-readable label for a CloudKit sync event's type, used both for the diagnostic event
    /// log (`appendEvent`) and to compose `recordError` messages.
    nonisolated static func kindLabel(for type: NSPersistentCloudKitContainer.EventType) -> String {
        if type == .setup { return "setup" }
        if type == .import { return "import" }
        if type == .export { return "export" }
        return "sync"
    }

    /// The follow-up effect for a CloudKit sync event, once it has already been appended to the
    /// diagnostic log (that append happens unconditionally in `observeCloudKitEvents` for every
    /// terminal event; this decides what — if anything — else changes). Pulled out as a pure,
    /// `nonisolated` function so the `.setup` / `.import` / `.export` × succeeded/failed decision
    /// matrix is unit-testable without a running `NSPersistentCloudKitContainer` — see
    /// `CloudKitEventHandlingTests`.
    enum SyncEffect: Equatable {
        /// Nothing further to do: the event is still in flight (`endDate == nil`), or it's a
        /// terminal event with no store mutation of its own — e.g. `.setup` succeeding, which has
        /// already been logged but has no rows to reload.
        case none
        /// A terminal failure with a concrete error — surface it via `recordError`.
        case recordError(message: String)
        /// A terminal `.import` success — reload rows and stamp `lastImportAt`.
        case importSucceeded(endDate: Date)
        /// A terminal `.export` success — stamp `lastExportAt`.
        case exportSucceeded(endDate: Date)
    }

    nonisolated static func syncEffect(
        type: NSPersistentCloudKitContainer.EventType,
        succeeded: Bool,
        endDate: Date?,
        error: Error?
    ) -> SyncEffect {
        guard let endDate else { return .none }
        if succeeded {
            if type == .import {
                return .importSucceeded(endDate: endDate)
            } else if type == .export {
                return .exportSucceeded(endDate: endDate)
            } else {
                // `.setup` (or any other future terminal-success type) — already logged above,
                // nothing else to mutate.
                return .none
            }
        }
        // Terminal failure. Mirrors the previous behavior: only surface `recordError` when
        // CloudKit actually attached an error; a failed event with no error is logged (above) but
        // not otherwise actionable.
        guard let error else { return .none }
        return .recordError(message: "CloudKit \(kindLabel(for: type)) failed: \(error.localizedDescription)")
    }

    private func appendEvent(timestamp: Date, kind: String, state: String, detail: String) {
        recentEvents.insert(.init(timestamp: timestamp, kind: kind, state: state, detail: detail), at: 0)
        if recentEvents.count > 12 {
            recentEvents = Array(recentEvents.prefix(12))
        }
    }

    // MARK: - Surface

    /// Insert a recording. Idempotent on id: if a row with the same id already exists it is
    /// updated in place rather than duplicated.
    public func add(_ r: Recording) {
        upsert(r)
        save()
        reload()
    }

    /// Seed this store from an existing recording snapshot. Duplicate ids are upserted, so the
    /// newest version of each record wins without creating extra rows.
    public func add(_ recordings: [Recording]) {
        for r in recordings { upsert(r) }
        save()
        reload()
    }

    /// Remove every row matching the recording's id. False when that could not be saved: the note is
    /// then back after a restart.
    @discardableResult
    public func delete(_ r: Recording) -> Bool {
        guard deleteByID(r.id) else { return false }
        let saved = save()
        reload()
        return saved
    }

    /// Every row, also one that arrived and is not shown yet. False when it could not be saved.
    public func eraseAll() -> Bool {
        guard let rows = try? context.fetch(FetchDescriptor<RecordingEntity>()) else { return false }
        for entity in rows { context.delete(entity) }
        let saved = save()
        reload()
        return saved
    }

    /// Reassign a recording's category. No-op if no matching row exists.
    public func setCategory(_ id: String, for recordingID: UUID) {
        guard let entity = firstEntity(id: recordingID) else { return }
        entity.category = id
        entity.modifiedAt = Date()
        save()
        reload()
    }

    /// Persist an AI-rewritten render + the preset that produced it. No-op if no matching
    /// row exists.
    public func setRender(_ text: String, presetID: String, for recordingID: UUID) {
        guard let entity = firstEntity(id: recordingID) else { return }
        entity.render = text
        entity.renderPresetID = presetID
        entity.modifiedAt = Date()
        save()
        reload()
    }

    /// Replace a recording's transcript after a retranscribe: new text, the engine that
    /// produced it, and its segments (nil clears stale diarization when a non-diarizing
    /// engine was used). No-op if no matching row exists.
    public func setTranscription(_ text: String, provider: ProviderID,
                                 segments: [SpeakerSegment]?, for recordingID: UUID) {
        guard let entity = firstEntity(id: recordingID) else { return }
        entity.transcription = text
        entity.providerRaw = provider.rawValue
        entity.segmentsData = segments.flatMap { try? JSONEncoder().encode($0) }
        entity.modifiedAt = Date()
        save()
        reload()
    }

    /// Write down that the saved audio is given to more engines (retranscribe). Called before it is
    /// sent, so it stays true when the engine fails. What was not known stays not known: a new
    /// engine says nothing about the first one. No-op if no matching row exists.
    public func addAudioTrail(_ trail: AudioTrail, for recordingID: UUID) {
        guard let entity = firstEntity(id: recordingID) else { return }
        let all = entity.recording.audioTrail.extended(with: trail)
        guard all.raw != entity.audioWentTo else { return }
        entity.audioWentTo = all.raw
        entity.modifiedAt = Date()
        save()
        reload()
    }

    /// Persist user-assigned speaker display names for a conversation recording (raw
    /// speaker id → name). No-op if no matching row exists.
    public func setSpeakerNames(_ names: [String: String], for recordingID: UUID) {
        guard let entity = firstEntity(id: recordingID) else { return }
        entity.speakerNamesData = RecordingEntity.encodeSpeakerNames(names)
        entity.modifiedAt = Date()
        save()
        reload()
    }

    /// Clear a recording's text-only fields (transcript, render, render preset, diarization
    /// segments) while leaving its audio filename and everything else untouched — the "Delete
    /// transcripts" storage cleanup (see StorageView). No-op if no matching row exists; does
    /// NOT save/reload on its own so a bulk caller can batch many of these into one save+reload
    /// (mirrors the pattern callers already use around `firstEntity`/`save()`).
    public func clearTranscript(for recordingID: UUID) {
        guard let entity = firstEntity(id: recordingID) else { return }
        entity.transcription = nil
        entity.render = nil
        entity.renderPresetID = nil
        entity.segmentsData = nil
        entity.modifiedAt = Date()
        save()
        reload()
    }

    /// Re-read the local SwiftData snapshot into `items`. This is honest about what it can and
    /// can't do: SwiftData exposes no public API to force an `NSPersistentCloudKitContainer`
    /// fetch, so this call does **not** reach out to CloudKit. The previous implementation posted
    /// `UIApplication.didBecomeActiveNotification` here, which was misleading busywork — nothing
    /// in this process observes that notification, and it isn't wired to CloudKit's import
    /// machinery regardless. All this method actually does is surface rows CloudKit has *already*
    /// imported into the local store since the last read (e.g. an import that landed in the
    /// background). Real cross-device delivery is push-driven: a silent remote-notification push
    /// wakes the process so `NSPersistentCloudKitContainer` can import on its own; there is no
    /// foreground call that substitutes for that.
    public func requestRefresh() {
        reload()
    }

    // MARK: - Reads

    private func reload() {
        // Newest recording first (by creation timestamp); among CloudKit-produced duplicates of
        // the same recording (identical timestamp), the newest `modifiedAt` sorts first so the
        // keep-first dedup below resolves the collision last-writer-wins.
        let descriptor = FetchDescriptor<RecordingEntity>(
            sortBy: [
                SortDescriptor(\.timestamp, order: .reverse),
                SortDescriptor(\.modifiedAt, order: .reverse)
            ]
        )
        let entities: [RecordingEntity]
        do {
            entities = try context.fetch(descriptor)
        } catch {
            recordError("Failed to fetch recordings: \(error.localizedDescription)")
            return
        }
        hasLoaded = true   // before `items`, whose subscribers look at it
        items = RecordingSync.dedupByID(entities.map(\.recording))
    }

    private func firstEntity(id: UUID) -> RecordingEntity? {
        // Fetch all matching then keep the first — CloudKit may have produced duplicates,
        // and we mutate a single canonical row (dedup at read hides the rest).
        var descriptor = FetchDescriptor<RecordingEntity>(
            predicate: #Predicate { $0.id == id },
            sortBy: [SortDescriptor(\.modifiedAt, order: .reverse)]
        )
        descriptor.fetchLimit = 1
        return (try? context.fetch(descriptor))?.first
    }

    private func upsert(_ r: Recording) {
        // Last-writer-wins: the incoming record only overwrites the stored row when it is at
        // least as new as what's already there (`lastWriteAt`, i.e. updatedAt ?? timestamp).
        // A stale or out-of-order write — e.g. an older copy arriving after a CloudKit sync —
        // is dropped so it can't clobber newer data. `modifiedAt` is carried from the winning
        // write so subsequent comparisons keep converging on the same latest state.
        let incoming = r.lastWriteAt
        if let existing = firstEntity(id: r.id) {
            guard incoming >= existing.modifiedAt else { return }
            existing.apply(r, modifiedAt: incoming)
        } else {
            context.insert(RecordingEntity(r, modifiedAt: incoming))
        }
    }

    private func deleteByID(_ id: UUID) -> Bool {
        let descriptor = FetchDescriptor<RecordingEntity>(
            predicate: #Predicate { $0.id == id }
        )
        guard let matches = try? context.fetch(descriptor) else { return false }
        for entity in matches { context.delete(entity) }
        return true
    }

    /// Persist pending context changes. Returns whether the save actually succeeded — callers
    /// that gate a durable side effect on "the write landed" (e.g. `migrateLegacyJSONIfNeeded()`
    /// setting the one-time migration flag) must check this rather than assume success just
    /// because `save()` was called; a save failure is already surfaced via `recordError`, so
    /// callers that don't need the outcome can ignore the return value.
    @discardableResult
    private func save() -> Bool {
        do {
            try context.save()
            return true
        } catch {
            recordError("Failed to save context: \(error.localizedDescription)")
            return false
        }
    }

    private func recordError(_ message: String) {
        lastErrorMessage = message
        Self.log.error("\(message, privacy: .public)")
    }

    // MARK: - Migration

    /// One-time import of the legacy `Documents/recordings.json` history into SwiftData.
    /// Idempotent on id (so a re-run can't duplicate) and gated on the `migratedV2` flag. The
    /// legacy `recordings.json` is deliberately LEFT IN PLACE as a durable local backup: if the
    /// CloudKit-backed container later fails to init (e.g. the user signs out of iCloud) the store
    /// falls back to the JSON backend, which must still find the history. The flag — not deleting
    /// the file — is what prevents a re-import.
    ///
    /// The flag is set ONLY after `save()` reports success. `context.save()` can fail (disk full,
    /// CloudKit schema not ready yet, etc.), and if the flag were set unconditionally right after,
    /// a failed import would never be retried and the imported-but-unsaved rows would vanish with
    /// the context, silently losing the recording history for good. Leaving the flag unset on
    /// failure means the next launch retries; `upsert`'s id-keyed dedup keeps that retry
    /// idempotent, so partially-saved rows from a prior attempt can't be duplicated. Mirrors
    /// `DigestSyncStore.migrateLegacyJSONIfNeeded()`.
    private func migrateLegacyJSONIfNeeded() {
        let defaults = UserDefaults.standard
        guard !defaults.bool(forKey: RecordingSync.migratedFlagKey) else { return }

        let fm = FileManager.default
        guard let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
        let jsonURL = docs.appendingPathComponent("recordings.json")
        guard fm.fileExists(atPath: jsonURL.path) else {
            // No legacy file — nothing to import, but still mark done so we don't re-check.
            defaults.set(true, forKey: RecordingSync.migratedFlagKey)
            return
        }

        guard let data = try? Data(contentsOf: jsonURL) else {
            Self.log.error("Migration: failed to read legacy recordings.json")
            return
        }
        let legacy = RecordingSync.decodeLegacy(data)
        for r in legacy { upsert(r) }
        guard save() else {
            // `save()` already called `recordError` — don't mark the migration done so it's
            // retried on the next launch instead of silently dropping the recording history.
            return
        }

        // The flag (not deleting the file) prevents re-import; recordings.json stays as the
        // JSON-backend fallback's durable copy.
        defaults.set(true, forKey: RecordingSync.migratedFlagKey)
    }
}
