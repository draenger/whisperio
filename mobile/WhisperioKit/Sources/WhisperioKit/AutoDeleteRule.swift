import Foundation

/// Which notes the schedule in Storage & data deletes, and when it has to ask first.
public enum AutoDeleteRule {
    public static func due(_ notes: [Recording], afterDays days: Int, now: Date = Date()) -> [Recording] {
        let cutoff = now.addingTimeInterval(-Double(max(1, days)) * 24 * 3600)
        return notes.filter { $0.timestamp < cutoff }
    }

    /// - Parameter agreedDays: the schedule the user said yes to, 0 when none. A shorter one deletes
    ///   notes that yes was not about.
    public static func mustAsk(agreedDays: Int, days: Int) -> Bool {
        agreedDays <= 0 || max(1, days) < agreedDays
    }
}
