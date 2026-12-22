import Foundation

/// The goal race that the runner types: the fields as texts, and the race that they give.
///
/// The rules are the rules of `apps/web/src/app/pages/plan/goalForm.ts`, so both clients accept the same goals.
public struct GoalEntry: Hashable, Sendable {
    /// The race distances, and another length.
    public enum Distance: String, Hashable, Sendable, CaseIterable, Identifiable {
        case fiveK, tenK, half, marathon, other

        public var id: String { rawValue }

        /// The length in meters, or `nil` for another length.
        public var meters: Double? {
            switch self {
            case .fiveK: 5000
            case .tenK: 10_000
            case .half: 21_097.5
            case .marathon: 42_195
            case .other: nil
            }
        }

        public var title: String {
            switch self {
            case .fiveK: "5 km"
            case .tenK: "10 km"
            case .half: "Half marathon"
            case .marathon: "Marathon"
            case .other: "Other"
            }
        }

        static func of(meters: Double) -> Distance { allCases.first { $0.meters.map { abs($0 - meters) < 1 } ?? false } ?? .other }
    }

    /// The shortest goal time of a race distance in seconds.
    private static let shortestSeconds = 600
    /// From this length a goal time needs its hours, so nobody reads `1:29` as minutes.
    private static let hoursFromMeters = 15_000.0

    public var name: String
    public var distance: Distance
    /// The length of another distance, in the unit of the runner.
    public var length: String
    /// The day as `yyyy-MM-dd`.
    public var date: String
    public var time: String

    /// The empty entry of a half marathon on `date`.
    public init(date: String) {
        (name, distance, length, self.date, time) = ("", .half, "", date, "")
    }

    /// The entry of a goal race.
    public init(_ race: GoalRace, unit: DistanceUnitChoice) {
        let meters = race.distanceKm * 1000
        name = race.name
        distance = .of(meters: meters)
        length = distance == .other ? Self.lengthText(meters: meters, unit: unit) : ""
        date = race.date
        time = RunFormat.duration(seconds: race.targetSeconds)
        // Below one hour the clock has no hours, and a long race needs them. The entry reads the time for its rounded length.
        if race.targetSeconds.rounded() < 3600, let shown = self.meters(unit: unit), shown >= Self.hoursFromMeters { time = "0:\(time)" }
    }

    /// The length of the race in meters, or `nil` while the text is not a length.
    public func meters(unit: DistanceUnitChoice) -> Double? {
        if let meters = distance.meters { return meters }
        guard let value = Double(length.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")), value.isFinite, value > 0 else { return nil }
        return unit.kilometers(from: value) * 1000
    }

    /// The target time in seconds, or `nil` while the text is not a time for the distance.
    public func seconds(unit: DistanceUnitChoice) -> Int? {
        guard let meters = meters(unit: unit) else { return nil }
        let parts = time.trimmingCharacters(in: .whitespaces).split(separator: ":", omittingEmptySubsequences: false)
        let needsHours = meters >= Self.hoursFromMeters
        guard parts.count == 3 || (parts.count == 2 && !needsHours), parts.allSatisfy({ !$0.isEmpty && $0.allSatisfy { ("0"..."9").contains($0) } }) else { return nil }
        let numbers = parts.compactMap { Int($0) }
        let hours = numbers.count == 3 ? numbers[0] : 0
        guard numbers.count == parts.count, let minutes = numbers.dropLast().last, let rest = numbers.last,
              hours < 100, minutes < 60, rest < 60, parts.last?.count == 2, parts.count == 2 || parts[1].count == 2
        else { return nil }
        let seconds = hours * 3600 + minutes * 60 + rest
        return seconds >= (distance == .other ? 1 : Self.shortestSeconds) ? seconds : nil
    }

    /// `true` when the race is today or later.
    public func isDay(from today: String) -> Bool { IsoDay.epochDay(date) != nil && date >= today }

    /// The goal race of the entry, or `nil` while a field is not valid.
    ///
    /// A race that keeps its distance keeps its exact length and the width of its goal range. A race without a name
    /// takes the name of its distance.
    public func race(changing previous: GoalRace?, today: String, unit: DistanceUnitChoice) -> GoalRace? {
        guard let meters = meters(unit: unit), let seconds = seconds(unit: unit), isDay(from: today) else { return nil }
        let opened = previous.map { GoalEntry($0, unit: unit) }
        let kept = opened?.distance == distance && opened?.length == length ? previous : nil
        let typed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let fallback = distance == .other ? unit.text(meters: meters) : distance.title
        let half = kept.map { Double($0.targetMaxSec - $0.targetMinSec) / 2 } ?? 0
        let keepsTime = previous != nil && opened?.time == time
        return GoalRace(
            name: typed.isEmpty ? fallback : typed, date: date, distanceKm: kept?.distanceKm ?? meters / 1000,
            targetMinSec: keepsTime ? previous?.targetMinSec ?? seconds : max(1, Int((Double(seconds) - half).rounded())),
            targetMaxSec: keepsTime ? previous?.targetMaxSec ?? seconds : max(1, Int((Double(seconds) + half).rounded()))
        )
    }

    /// The shortest text of a length with up to 3 decimals.
    private static func lengthText(meters: Double, unit: DistanceUnitChoice) -> String {
        let value = (unit.value(km: meters / 1000) * 1000).rounded() / 1000
        return value == value.rounded() ? RunFormat.fixed(value, digits: 0) : "\(value)"
    }
}
