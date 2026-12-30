import Foundation

/// The names of Monday-to-Sunday weeks on the phone, such as `This week` or `Week 51 (14 to 20 Dec)`.
public enum WeekLabel {
    private static let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

    /// Returns the day number of the Monday of the week that holds `epochDay`.
    public static func weekStart(epochDay: Int) -> Int {
        epochDay - IsoDay.mondayIndex(epochDay: epochDay)
    }

    /// Returns the ISO 8601 week number of a day: week 1 is the week with the first Thursday of the year.
    public static func isoWeekNumber(epochDay: Int) -> Int {
        let thursday = weekStart(epochDay: epochDay) + 3
        let year = IsoDay.string(epochDay: thursday).prefix(4)
        guard let januaryFirst = IsoDay.epochDay("\(year)-01-01") else { return 1 }
        return (thursday - januaryFirst) / 7 + 1
    }

    /// Returns the days of a week as text: `14 to 20 Dec`, or `30 Nov to 6 Dec` when the week spans 2 months.
    public static func range(weekStart: Int) -> String {
        let (startDay, startMonth) = dayAndMonth(weekStart)
        let (endDay, endMonth) = dayAndMonth(weekStart + 6)
        if startMonth == endMonth { return "\(startDay) to \(endDay) \(endMonth)" }
        return "\(startDay) \(startMonth) to \(endDay) \(endMonth)"
    }

    /// Returns the full name of a week, for example `Week 51 (14 to 20 Dec)`.
    public static func full(weekStart: Int) -> String {
        "Week \(isoWeekNumber(epochDay: weekStart)) (\(range(weekStart: weekStart)))"
    }

    /// Returns the name of a week in the runs feed: `This week`, `Last week`, or the number of an older week, such as `Week 51`.
    public static func feedName(weekStart: Int, today: Int) -> String {
        switch (self.weekStart(epochDay: today) - weekStart) / 7 {
        case 0: "This week"
        case 1: "Last week"
        default: "Week \(isoWeekNumber(epochDay: weekStart))"
        }
    }

    /// Groups the indices of `days` (`yyyy-MM-dd` texts) by their week, in the order of their first day.
    ///
    /// A text that is not a valid date is left out.
    public static func group(days: [String]) -> [(weekStart: Int, indices: [Int])] {
        var order: [Int] = []
        var groups: [Int: [Int]] = [:]
        for (index, text) in days.enumerated() {
            guard let day = IsoDay.epochDay(text) else { continue }
            let start = weekStart(epochDay: day)
            if groups[start] == nil { order.append(start) }
            groups[start, default: []].append(index)
        }
        return order.map { ($0, groups[$0] ?? []) }
    }

    private static func dayAndMonth(_ epochDay: Int) -> (Int, String) {
        let parts = IsoDay.string(epochDay: epochDay).split(separator: "-")
        let month = parts.count == 3 ? Int(parts[1]) ?? 1 : 1
        let day = parts.count == 3 ? Int(parts[2]) ?? 1 : 1
        return (day, months[max(0, min(11, month - 1))])
    }
}
