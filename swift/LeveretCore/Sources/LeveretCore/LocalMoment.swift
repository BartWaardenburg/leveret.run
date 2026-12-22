import Foundation

/// Texts of a moment in one time zone, so the day and the time of day always agree.
public enum LocalMoment {
    private static let weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    private static let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

    /// Returns the start of a run, for example `Mon 4 Jan at 00:30`.
    ///
    /// The weekday, the day, the month and the time of day all come from `timeZone`.
    public static func start(epochMs: Int64, timeZone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let date = Date(timeIntervalSince1970: Double(epochMs) / 1000)
        let parts = calendar.dateComponents([.weekday, .day, .month, .hour, .minute], from: date)
        let weekday = weekdays[max(0, min(6, (parts.weekday ?? 1) - 1))]
        let month = months[max(0, min(11, (parts.month ?? 1) - 1))]
        let hour = parts.hour ?? 0
        let minute = parts.minute ?? 0
        return "\(weekday) \(parts.day ?? 1) \(month) at \(hour < 10 ? "0" : "")\(hour):\(minute < 10 ? "0" : "")\(minute)"
    }
}
