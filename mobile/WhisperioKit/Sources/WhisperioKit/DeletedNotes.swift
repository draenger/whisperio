import Foundation

// What else goes when a note is deleted: its audio, the day summary made from it, and the copies of
// its text. The decisions are here, without files or a database, so they can be tested.

/// The notes this device has seen, to notice one that was deleted on another device. Audio is never
/// synced, so nobody else can delete it here. Holds ids and file names, no text.
public struct KnownNotes: Codable, Equatable, Sendable {
    /// Note id -> name of its audio file, or "".
    public private(set) var files: [UUID: String] = [:]
    /// Gone in a way that may not be a deletion. Nothing of these is deleted until the user says so.
    public private(set) var held: [UUID: String] = [:]
    /// Audio without a note that the user chose to keep.
    public private(set) var kept: Set<String> = []
    private var store = ""
    private var account = ""

    public init() {}

    /// Compares with the notes that are there now and returns the ones deleted on another device.
    ///
    /// A note can also be missing because iCloud was signed out (the system then empties the local
    /// database), the account was changed, or another database file was opened. Then nothing is
    /// returned. When everything or a large part is gone at once, it goes to `held`.
    /// - Parameters:
    ///   - store: the database file the notes come from.
    ///   - account: the iCloud account in use, nil when signed out or when the database is not synced.
    public mutating func deletedElsewhere(present: [UUID: String], store: String, account: String?) -> [UUID: String] {
        held = held.filter { present[$0.key] == nil }
        let before = files
        let comparable = account != nil && store == self.store && account == self.account
        files = present
        self.store = store
        self.account = account ?? ""
        guard comparable else { return [:] }
        let missing = before.filter { present[$0.key] == nil }
        guard !missing.isEmpty else { return [:] }
        if present.isEmpty || missing.count > 20 || missing.count * 2 > before.count {
            held.merge(missing) { _, new in new }
            return [:]
        }
        return missing
    }

    /// Deleted on this device, so their absence is no news.
    public mutating func forget(_ ids: some Sequence<UUID>) {
        for id in ids { files[id] = nil; held[id] = nil }
    }

    /// The user keeps this audio. It is not asked about again.
    public mutating func keep(_ names: some Sequence<String>) { kept.formUnion(names) }

    public mutating func forgetEverything() { files = [:]; held = [:]; kept = [] }
}

/// Audio left behind by versions that deleted only the note.
public enum OrphanAudio {
    public struct File: Equatable, Sendable {
        public let name: String
        public let modified: Date
        public let bytes: Int64

        public init(name: String, modified: Date, bytes: Int64) {
            self.name = name; self.modified = modified; self.bytes = bytes
        }
    }

    /// Files the app itself wrote, older than 30 days, that belong to no note. Empty when there are
    /// no notes at all: a history that did not load looks the same.
    public static func find(in files: [File], usedBy notes: Set<String>, historyIsEmpty: Bool, now: Date = Date()) -> [File] {
        guard !historyIsEmpty else { return [] }
        let cutoff = now.addingTimeInterval(-30 * 24 * 3600)
        return files.filter { isOurs($0.name) && $0.modified < cutoff && !notes.contains($0.name) }
    }

    /// Whether the name is one the app gives to a recording.
    public static func isOurs(_ name: String) -> Bool {
        ["whisperio-", "wz-output-", "from-watch-"].contains { name.hasPrefix($0) }
            && ["m4a", "caf", "wav"].contains((name as NSString).pathExtension.lowercased())
    }
}

/// `recordings.json` and `journal.json` stay as a backup after the move to the database. What is
/// deleted has to leave them too.
public enum LegacyCopies {
    /// The JSON list without the entries with these ids, or nil when there is nothing to change. Works
    /// on the raw JSON, so fields this version does not know stay.
    public static func removing(ids: Set<String>, from data: Data) -> Data? {
        guard let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return nil }
        let wanted = Set(ids.map { $0.lowercased() })
        let rest = list.filter { !wanted.contains(($0["id"] as? String ?? "").lowercased()) }
        guard rest.count < list.count else { return nil }
        return try? JSONSerialization.data(withJSONObject: rest)
    }

    /// The same in the file and in the copy set aside when it could not be read. False when a file
    /// is there but cannot be opened or written now, for example on a locked phone.
    public static func remove(ids: Set<String>, at url: URL, options: Data.WritingOptions = []) -> Bool {
        var done = true
        for file in both(url) where FileManager.default.fileExists(atPath: file.path) {
            guard let data = try? Data(contentsOf: file) else { done = false; continue }
            guard let rest = removing(ids: ids, from: data) else { continue }
            do { try rest.write(to: file, options: options.union(.atomic)) } catch { done = false }
        }
        return done
    }

    public static func erase(at url: URL) -> Bool {
        for file in both(url) { try? FileManager.default.removeItem(at: file) }
        return both(url).allSatisfy { !FileManager.default.fileExists(atPath: $0.path) }
    }

    private static func both(_ url: URL) -> [URL] { [url, url.appendingPathExtension("bak")] }
}

/// Ids whose text still has to leave a place that could not be reached at once. Survives a restart.
public struct PendingDeletions: Sendable {
    public static let digests = PendingDeletions(key: "deleted.notes.digests.v1")
    public static let legacy = PendingDeletions(key: "deleted.notes.legacy.v1")
    private let key: String

    init(key: String) { self.key = key }

    public var ids: Set<UUID> {
        Set((UserDefaults.standard.stringArray(forKey: key) ?? []).compactMap(UUID.init(uuidString:)))
    }

    public func add(_ new: some Sequence<UUID>) { save(ids.union(new)) }
    public func remove(_ done: Set<UUID>) { save(ids.subtracting(done)) }

    private func save(_ ids: Set<UUID>) {
        if ids.isEmpty { UserDefaults.standard.removeObject(forKey: key) }
        else { UserDefaults.standard.set(ids.map(\.uuidString), forKey: key) }
    }
}

extension DailyDigest {
    /// What a deleted note means for a day.
    public enum AfterDeletion: Equatable, Sendable {
        case unchanged
        case remove
        case replace(DailyDigest)
        /// The day names the note, but an older version saved it and did not write down whether the
        /// text was made from the notes or written by the user. Holds the day without the note.
        case ask(DailyDigest)
    }

    /// Whether the text was made from the notes, so that it may repeat any of them.
    public var summaryIsFromNotes: Bool { groups.contains { $0.summaryFromNotes == true } }

    public func afterDeleting(_ ids: Set<UUID>) -> AfterDeletion {
        guard !ids.isDisjoint(with: recordingIDs + groups.flatMap(\.recordingIDs)) else { return .unchanged }
        var rest = self
        rest.recordingIDs.removeAll(where: ids.contains)
        rest.groups = groups.compactMap { group in
            var g = group
            g.recordingIDs.removeAll(where: ids.contains)
            return g.recordingIDs.isEmpty ? nil : g
        }
        let hasText = !(summary ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return hasText && !summaryIsFromNotes ? .ask(rest) : rest.withoutSummary()
    }

    /// The day with no text, or `.remove` when no note is left in it.
    public func withoutSummary() -> AfterDeletion {
        guard !recordingIDs.isEmpty else { return .remove }
        var d = self
        d.summary = nil
        d.summaryGeneratedAt = nil
        for i in d.groups.indices { d.groups[i].blurb = nil; d.groups[i].summaryFromNotes = nil }
        return .replace(d)
    }
}

extension Array where Element == DigestGroup {
    /// The groups of a day whose text was made from these notes.
    public var withSummaryFromNotes: [DigestGroup] {
        map { var g = $0; g.summaryFromNotes = true; return g }
    }
}
