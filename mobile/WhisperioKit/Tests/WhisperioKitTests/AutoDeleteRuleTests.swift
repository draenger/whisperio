import Foundation
import Testing
@testable import WhisperioKit

struct AutoDeleteRuleTests {
    @Test func onlyNotesOlderThanTheScheduleAreDue() {
        let now = Date()
        let notes = [0.5, 6.9, 7.1, 400].map {
            Recording(filename: "\($0)", timestamp: now.addingTimeInterval(-$0 * 86_400), duration: 1)
        }
        #expect(AutoDeleteRule.due(notes, afterDays: 7, now: now).map(\.filename) == ["7.1", "400.0"])
        // A damaged setting must not mean "everything".
        #expect(AutoDeleteRule.due(notes, afterDays: 0, now: now).count == 3)
        #expect(AutoDeleteRule.due(notes, afterDays: -5, now: now).count == 3)
    }

    @Test func itAsksOnceAndAgainForAShorterSchedule() {
        #expect(AutoDeleteRule.mustAsk(agreedDays: 0, days: 7))
        #expect(!AutoDeleteRule.mustAsk(agreedDays: 7, days: 7))
        #expect(!AutoDeleteRule.mustAsk(agreedDays: 7, days: 30))
        #expect(AutoDeleteRule.mustAsk(agreedDays: 7, days: 1))
    }
}
