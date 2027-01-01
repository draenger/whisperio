import Foundation
import Testing
import WhisperioKit
@testable import AppEngine

/// Deleting audio: both places it can be in, and nothing outside them.
@Suite(.serialized) struct AudioStoreTests {
    private let tmp = FileManager.default.temporaryDirectory

    private func write(_ url: URL, age: TimeInterval = 0) throws {
        try Data("audio".utf8).write(to: url)
        try FileManager.default.setAttributes([.modificationDate: Date().addingTimeInterval(-age)], ofItemAtPath: url.path)
    }
    private func exists(_ url: URL) -> Bool { FileManager.default.fileExists(atPath: url.path) }

    @Test func aClipGoesFromBothPlaces() throws {
        let name = "whisperio-\(UUID().uuidString).m4a"
        let places = [AudioStore.folder, tmp].map { $0.appendingPathComponent(name) }
        for p in places { try write(p) }
        AudioStore.delete(name)
        for p in places { #expect(!exists(p)) }
    }

    @Test func aNameCannotPointOutsideTheFolders() throws {
        let outside = AudioStore.folder.deletingLastPathComponent().appendingPathComponent("outside-\(UUID().uuidString).json")
        try write(outside)
        defer { try? FileManager.default.removeItem(at: outside) }
        for name in ["../\(outside.lastPathComponent)", "..", ".", ""] { AudioStore.delete(name) }
        #expect(exists(outside))
        #expect(exists(AudioStore.folder))
    }

    @Test func eraseAllTakesEveryRecordingAndNoOtherFile() throws {
        let ours = [AudioStore.folder.appendingPathComponent("any.m4a")]
            + ["whisperio-a.m4a", "whisperio-b.caf", "from-watch-c.m4a", "wz-output-d.caf"].map { tmp.appendingPathComponent($0) }
        let other = tmp.appendingPathComponent("song-\(UUID().uuidString).m4a")
        for u in ours + [other] { try write(u) }
        defer { try? FileManager.default.removeItem(at: other) }
        #expect(AudioStore.eraseAll())
        for u in ours { #expect(!exists(u), "\(u.lastPathComponent)") }
        #expect(exists(other))
    }

    @Test func onlyOldCopiesFromTheWatchAreTidiedUp() throws {
        let old = tmp.appendingPathComponent("from-watch-old.m4a"), fresh = tmp.appendingPathComponent("from-watch-new.m4a")
        try write(old, age: 7200); try write(fresh)
        defer { try? FileManager.default.removeItem(at: fresh) }
        AudioStore.removeOldWatchCopies()
        #expect(!exists(old))
        #expect(exists(fresh))
    }
}
