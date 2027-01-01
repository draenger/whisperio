import Foundation
import WhisperioKit

// Durable home for kept dictation audio. Clips are recorded into the temp directory
// (AudioRecorder) and — when "Keep audio recordings" is on — moved here on save. tmp is
// purged by iOS at will (relaunch, low storage), which is why kept audio used to vanish
// and Detail showed "No audio saved" after a while. Lookup self-heals: a clip still
// sitting in tmp is adopted into the durable folder on first access.
enum AudioStore {
    static var folder: URL {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let dir = docs.appendingPathComponent("Audio", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    /// Kept-clip class from `FileProtectionPolicy` (`.complete` only while protected data is
    /// available; off the main thread we can't ask, so the safe default class is used).
    private static func protectKept(_ url: URL) {
        let available = Thread.isMainThread
            && MainActor.assumeIsolated { FileProtection.isProtectedDataAvailable }
        FileProtection.apply(.keptClip, to: url, protectedDataAvailable: available)
    }

    /// Move a freshly recorded clip out of tmp into durable storage. Idempotent; a clip
    /// already adopted (or already gone) is left as-is.
    static func persist(_ filename: String) {
        guard !filename.isEmpty else { return }
        let src = FileManager.default.temporaryDirectory.appendingPathComponent(filename)
        let dst = folder.appendingPathComponent(filename)
        guard !FileManager.default.fileExists(atPath: dst.path),
              FileManager.default.fileExists(atPath: src.path) else { return }
        try? FileManager.default.moveItem(at: src, to: dst)
        protectKept(dst)   // kept clips are only read while unlocked
    }

    /// Durable-first lookup; adopts a tmp survivor into the durable folder on the way.
    static func url(for filename: String) -> URL? {
        guard !filename.isEmpty else { return nil }
        let dst = folder.appendingPathComponent(filename)
        if FileManager.default.fileExists(atPath: dst.path) { return dst }
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(filename)
        if FileManager.default.fileExists(atPath: tmp.path) {
            try? FileManager.default.moveItem(at: tmp, to: dst)
            protectKept(dst)
            return FileManager.default.fileExists(atPath: dst.path) ? dst : tmp
        }
        return nil
    }

    /// Remove a clip from both possible homes (durable + a not-yet-adopted tmp copy).
    static func delete(_ filename: String) {
        // Names also arrive over iCloud: only a plain name inside the two folders.
        guard !filename.isEmpty, filename != ".", filename != "..",
              (filename as NSString).lastPathComponent == filename else { return }
        for dir in [folder, FileManager.default.temporaryDirectory] {
            try? FileManager.default.removeItem(at: dir.appendingPathComponent(filename))
        }
    }

    /// Every clip: the durable folder plus the app's own recordings still in tmp, the set
    /// Storage & data measures and deletes over.
    static func allFiles() -> [URL] {
        contents(of: folder) + contents(of: FileManager.default.temporaryDirectory)
            .filter { OrphanAudio.isOurs($0.lastPathComponent) }
    }

    static func size(of url: URL) -> Int64 {
        Int64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
    }

    /// `allFiles()` with what is needed to tell which of them have no note.
    static func listing() -> [OrphanAudio.File] {
        allFiles().map { url in
            let modified = try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
            return .init(name: url.lastPathComponent, modified: modified ?? Date(), bytes: size(of: url))
        }
    }

    /// Everything. False when a file is still there afterwards.
    static func eraseAll() -> Bool {
        for url in allFiles() { try? FileManager.default.removeItem(at: url) }
        return allFiles().isEmpty
    }

    /// Copies of dictations from the Watch that were left behind when the app was stopped while it
    /// transcribed one. A copy that may still be in use is younger.
    static func removeOldWatchCopies(now: Date = Date()) {
        for url in contents(of: FileManager.default.temporaryDirectory) where url.lastPathComponent.hasPrefix("from-watch-") {
            let modified = try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
            if now.timeIntervalSince(modified ?? now) > 3600 { try? FileManager.default.removeItem(at: url) }
        }
    }

    private static func contents(of dir: URL) -> [URL] {
        (try? FileManager.default.contentsOfDirectory(
            at: dir, includingPropertiesForKeys: [.fileSizeKey, .contentModificationDateKey])) ?? []
    }
}
