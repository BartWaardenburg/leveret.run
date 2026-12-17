import Foundation

/// Calendar days as `yyyy-MM-dd` text and as day numbers since 1970-01-01.
///
/// The arithmetic uses the proleptic Gregorian calendar without a time zone, so every result is deterministic.
public enum IsoDay {
    /// Returns the day number of `text`, or `nil` when the text is not a valid `yyyy-MM-dd` date.
    public static func epochDay(_ text: String) -> Int? {
        let parts = text.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
              let year = Int(parts[0]), let month = Int(parts[1]), let day = Int(parts[2]),
              (1...12).contains(month), day >= 1, day <= daysInMonth(year: year, month: month)
        else { return nil }
        return daysFromCivil(year: year, month: month, day: day)
    }

    /// Returns the `yyyy-MM-dd` text of a day number.
    public static func string(epochDay: Int) -> String {
        let (year, month, day) = civilFromDays(epochDay)
        let yearText = String(year)
        let paddedYear = String(repeating: "0", count: max(0, 4 - yearText.count)) + yearText
        return "\(paddedYear)-\(month < 10 ? "0" : "")\(month)-\(day < 10 ? "0" : "")\(day)"
    }

    /// Returns the day `offset` days after `text`, or `nil` for an invalid date.
    public static func adding(_ offset: Int, to text: String) -> String? {
        epochDay(text).map { string(epochDay: $0 + offset) }
    }

    /// Returns the weekday of a day number, with Monday as 0 and Sunday as 6.
    public static func mondayIndex(epochDay: Int) -> Int {
        // 1970-01-01 was a Thursday, which is index 3.
        ((epochDay + 3) % 7 + 7) % 7
    }

    /// Returns the UTC `yyyy-MM-dd` text of a moment in milliseconds since 1970.
    ///
    /// The API files each run and its load under this day (`isoDateOf` in `apps/api/src/userStore/store.ts`),
    /// so a client that groups runs by this day puts the kilometers and the load on the same day.
    public static func utcString(epochMs: Int64) -> String {
        let millisecondsPerDay: Int64 = 86_400_000
        let days = epochMs >= 0 ? epochMs / millisecondsPerDay : (epochMs - millisecondsPerDay + 1) / millisecondsPerDay
        return string(epochDay: Int(days))
    }

    /// Returns the `yyyy-MM-dd` text of `date` in `timeZone`.
    public static func string(from date: Date, timeZone: TimeZone = .current) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        let days = daysFromCivil(year: parts.year ?? 1970, month: parts.month ?? 1, day: parts.day ?? 1)
        return string(epochDay: days)
    }

    private static func daysInMonth(year: Int, month: Int) -> Int {
        switch month {
        case 2:
            let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
            return leap ? 29 : 28
        case 4, 6, 9, 11:
            return 30
        default:
            return 31
        }
    }

    // The two conversions below are the civil calendar algorithms of Howard Hinnant.
    private static func daysFromCivil(year: Int, month: Int, day: Int) -> Int {
        let shiftedYear = month <= 2 ? year - 1 : year
        let era = (shiftedYear >= 0 ? shiftedYear : shiftedYear - 399) / 400
        let yearOfEra = shiftedYear - era * 400
        let dayOfYear = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1
        let dayOfEra = yearOfEra * 365 + yearOfEra / 4 - yearOfEra / 100 + dayOfYear
        return era * 146_097 + dayOfEra - 719_468
    }

    private static func civilFromDays(_ days: Int) -> (Int, Int, Int) {
        let shifted = days + 719_468
        let era = (shifted >= 0 ? shifted : shifted - 146_096) / 146_097
        let dayOfEra = shifted - era * 146_097
        let yearOfEra = (dayOfEra - dayOfEra / 1460 + dayOfEra / 36524 - dayOfEra / 146_096) / 365
        let dayOfYear = dayOfEra - (365 * yearOfEra + yearOfEra / 4 - yearOfEra / 100)
        let monthIndex = (5 * dayOfYear + 2) / 153
        let day = dayOfYear - (153 * monthIndex + 2) / 5 + 1
        let month = monthIndex < 10 ? monthIndex + 3 : monthIndex - 9
        let year = yearOfEra + era * 400 + (month <= 2 ? 1 : 0)
        return (year, month, day)
    }
}
