import Foundation
import Testing
@testable import WhisperioKit

/// What a deleted note takes with it, and when a missing note must not count as a deleted one.
struct DeletedNotesTests {
    private let ids = (0..<30).map { _ in UUID() }
    private func notes(_ range: Range<Int>) -> [UUID: String] {
        Dictionary(uniqueKeysWithValues: range.map { (ids[$0], "whisperio-\($0).m4a") })
    }

    private func known(_ present: [UUID: String], account: String? = "A") -> KnownNotes {
        var k = KnownNotes()
        _ = k.deletedElsewhere(present: present, store: "s", account: account)
        return k
    }

    // MARK: - Deleted on another device

    @Test func aNoteDeletedOnAnotherDeviceIsReportedOnce() {
        var k = known(notes(0..<5))
        #expect(k.deletedElsewhere(present: notes(1..<5), store: "s", account: "A") == [ids[0]: "whisperio-0.m4a"])
        #expect(k.deletedElsewhere(present: notes(1..<5), store: "s", account: "A").isEmpty)
        #expect(k.held.isEmpty)
    }

    /// The app may have been closed when the deletion came.
    @Test func itIsNoticedAfterARestartToo() throws {
        var k = try JSONDecoder().decode(KnownNotes.self, from: JSONEncoder().encode(known(notes(0..<5))))
        #expect(k.deletedElsewhere(present: notes(1..<5), store: "s", account: "A").count == 1)
    }

    @Test func aNoteDeletedHereIsNotNews() {
        var k = known(notes(0..<5))
        k.forget([ids[0]])
        #expect(k.deletedElsewhere(present: notes(1..<5), store: "s", account: "A").isEmpty)
    }

    /// Signing out of iCloud empties the database of the app; signing in fills it again bit by bit.
    @Test func signingOutAndInDeletesNothing() {
        var k = known(notes(0..<10))
        #expect(k.deletedElsewhere(present: [:], store: "s", account: nil).isEmpty)
        for n in 1...10 { #expect(k.deletedElsewhere(present: notes(0..<n), store: "s", account: "A").isEmpty) }
        #expect(k.held.isEmpty)
    }

    @Test func anEmptiedDatabaseWithTheSameAccountIsHeldUntilTheNotesAreBack() {
        var k = known(notes(0..<10))
        #expect(k.deletedElsewhere(present: [:], store: "s", account: "A").isEmpty)
        #expect(k.held.count == 10)
        #expect(k.deletedElsewhere(present: notes(0..<4), store: "s", account: "A").isEmpty)
        #expect(k.held.count == 6)
        #expect(k.deletedElsewhere(present: notes(0..<10), store: "s", account: "A").isEmpty)
        #expect(k.held.isEmpty)
    }

    @Test func manyAtOnceAreHeld() {
        var half = known(notes(0..<4))
        #expect(half.deletedElsewhere(present: notes(3..<4), store: "s", account: "A").isEmpty)
        #expect(half.held.count == 3)
        // More than 20, although it is less than half.
        let others = Dictionary(uniqueKeysWithValues: (0..<60).map { _ in (UUID(), "") })
        var many = known(notes(0..<21).merging(others) { a, _ in a })
        #expect(many.deletedElsewhere(present: others, store: "s", account: "A").isEmpty)
        #expect(many.held.count == 21)
    }

    @Test func anotherAccountAnotherDatabaseOrNoSyncDeletesNothing() {
        for (store, account) in [("s", "B"), ("other", "A"), ("s", nil)] as [(String, String?)] {
            var k = known(notes(0..<5))
            #expect(k.deletedElsewhere(present: notes(1..<5), store: store, account: account).isEmpty)
            #expect(k.held.isEmpty)
        }
    }

    // MARK: - Audio without a note

    @Test func onlyOldFilesOfTheAppWithoutANoteAreFound() {
        let now = Date()
        func file(_ name: String, days: Double) -> OrphanAudio.File {
            .init(name: name, modified: now.addingTimeInterval(-days * 86_400), bytes: 1)
        }
        let files = [file("whisperio-old.m4a", days: 31), file("whisperio-used.m4a", days: 31), file("whisperio-new.m4a", days: 29),
                     file("song.m4a", days: 400), file("whisperio-notes.txt", days: 400), file("wz-output-old.caf", days: 31)]
        #expect(OrphanAudio.find(in: files, usedBy: ["whisperio-used.m4a"], historyIsEmpty: false, now: now).map(\.name)
                == ["whisperio-old.m4a", "wz-output-old.caf"])
        #expect(OrphanAudio.find(in: files, usedBy: [], historyIsEmpty: true, now: now).isEmpty)
    }

    // MARK: - Old copies of the text

    @Test func aNoteLeavesTheOldFileAndItsBackup() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let url = dir.appendingPathComponent("recordings.json")
        let gone = Recording(filename: "a.m4a", duration: 1, transcription: "SECRET")
        let stays = Recording(filename: "b.m4a", duration: 1.25, transcription: "stays")
        let data = try JSONEncoder().encode([gone, stays])
        for file in [url, url.appendingPathExtension("bak")] { try data.write(to: file) }

        #expect(LegacyCopies.remove(ids: [gone.id.uuidString], at: url))
        for file in [url, url.appendingPathExtension("bak")] {
            let left = try Data(contentsOf: file)
            #expect(!String(decoding: left, as: UTF8.self).contains("SECRET"))
            #expect(try JSONDecoder().decode([Recording].self, from: left).map(\.id) == [stays.id])
        }
        #expect(LegacyCopies.remove(ids: [UUID().uuidString], at: dir.appendingPathComponent("none.json")))
        #expect(LegacyCopies.erase(at: url))
        #expect(try FileManager.default.contentsOfDirectory(atPath: dir.path).isEmpty)
    }

    @Test func aFileThatIsNotAListIsLeftAlone() {
        #expect(LegacyCopies.removing(ids: ["x"], from: Data("not json".utf8)) == nil)
        #expect(LegacyCopies.removing(ids: ["x"], from: Data(#"[{"id":"y"}]"#.utf8)) == nil)
    }

    // MARK: - The day summary

    private func day(_ n: Int, summary: String?, fromNotes: Bool) -> DailyDigest {
        let groups = [DigestGroup(categoryID: "work", recordingIDs: Array(ids[0..<n]))]
        return DailyDigest(id: "2027-01-01", date: Date(timeIntervalSince1970: 0), recordingIDs: Array(ids[0..<n]),
                           groups: fromNotes ? groups.withSummaryFromNotes : groups, summary: summary,
                           summaryGeneratedAt: summary == nil ? nil : Date())
    }

    @Test func aSummaryMadeFromADeletedNoteGoes() throws {
        guard case .replace(let rest) = day(2, summary: "text", fromNotes: true).afterDeleting([ids[0]]) else {
            Issue.record("the summary stayed"); return
        }
        #expect(rest.summary == nil && rest.summaryGeneratedAt == nil)
        #expect(rest.recordingIDs == [ids[1]] && rest.groups.map(\.recordingIDs) == [[ids[1]]])
        #expect(day(1, summary: "text", fromNotes: true).afterDeleting([ids[0]]) == .remove)
        #expect(day(2, summary: "text", fromNotes: true).afterDeleting([ids[5]]) == .unchanged)
    }

    /// Before this version nothing said whether the user wrote the text.
    @Test func aTextThatMayBeTheUsersOwnIsAskedAbout() {
        guard case .ask(let rest) = day(1, summary: "my own page", fromNotes: false).afterDeleting([ids[0]]) else {
            Issue.record("not asked"); return
        }
        #expect(rest.summary == "my own page")
        #expect(rest.recordingIDs.isEmpty)
        #expect(rest.withoutSummary() == .remove)
        #expect(day(2, summary: nil, fromNotes: false).afterDeleting([ids[0]]) != .unchanged)
    }

    @Test func theMarkSurvivesSavingAndOlderDataHasNone() throws {
        let saved = try JSONDecoder().decode(DailyDigest.self, from: JSONEncoder().encode(day(1, summary: "x", fromNotes: true)))
        #expect(saved.summaryIsFromNotes)
        let old = try JSONDecoder().decode(DigestGroup.self, from: Data(#"{"categoryID":"work","recordingIDs":[]}"#.utf8))
        #expect(old.summaryFromNotes == nil)
    }

    @Test func whatCouldNotBeCleanedIsRemembered() {
        let queue = PendingDeletions(key: "test.pending")
        queue.add([ids[0], ids[1]])
        #expect(PendingDeletions(key: "test.pending").ids == [ids[0], ids[1]])
        queue.remove([ids[0], ids[1]])
        #expect(queue.ids.isEmpty)
    }
}
