import Foundation

/// The texts of a week header in the runs list. Every week has the same parts.
public struct WeekHeaderText: Hashable, Sendable {
    /// `This week`, `Last week`, or the number of an older week, for example `Week 51`.
    public let name: String
    /// The days of the week, for example `14 to 20 Dec`.
    public let range: String
    /// The distance, the number of runs and the total time, for example `38.1 km, 4 runs, 3h 22m`.
    public let totals: String

    /// `weekStart` is the day number of the Monday, and `today` is a day number.
    public init(weekStart: Int, today: Int, meters: Double, seconds: Double, runs: Int, unit: DistanceUnitChoice) {
        name = WeekLabel.feedName(weekStart: weekStart, today: today)
        range = WeekLabel.range(weekStart: weekStart)
        totals = [unit.text(meters: meters), runs == 1 ? "1 run" : "\(runs) runs", RunFormat.hoursMinutes(seconds: seconds)]
            .joined(separator: ", ")
    }
}
