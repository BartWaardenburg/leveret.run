import Foundation

/// One best effort: the fastest elapsed time over a standard distance inside one run.
public struct EffortRecord: Codable, Hashable, Sendable {
    public let distanceM: Int
    public let elapsedSeconds: Double
    /// The day of the run as `yyyy-MM-dd`.
    public let date: String
    public let runId: String

    public init(distanceM: Int, elapsedSeconds: Double, date: String, runId: String) {
        self.distanceM = distanceM
        self.elapsedSeconds = elapsedSeconds
        self.date = date
        self.runId = runId
    }

    /// The pace of the effort in seconds per kilometer.
    public var secondsPerKm: Double {
        RunFormat.secondsPerKm(meters: Double(distanceM), seconds: elapsedSeconds) ?? 0
    }
}

/// One row of a ranked list of best efforts.
public struct RankedEffort: Hashable, Sendable, Identifiable {
    /// The place in the list, from 1.
    public let rank: Int
    public let record: EffortRecord
    /// The seconds behind the fastest effort. The fastest effort has 0.
    public let gapSeconds: Double
    /// The speed of the effort as a share of the fastest speed, from 0 to 1. The bar length uses it.
    public let barFraction: Double

    public var id: String { "\(rank)-\(record.runId)" }
}

/// One point of the progression of a distance: an effort and the fastest time up to its date.
public struct ProgressionPoint: Hashable, Sendable, Identifiable {
    public let record: EffortRecord
    /// The fastest elapsed time on or before the date of this effort.
    public let bestSoFar: Double
    /// `true` when this effort set a new fastest time.
    public let isRecord: Bool

    public var id: String { "\(record.date)-\(record.runId)" }
}

/// Ranking and progression of best efforts.
public enum BestEfforts {
    /// The standard distances in meters, the same list as `STANDARD_EFFORT_DISTANCES_M` in `packages/models`.
    public static let standardDistances: [Int] = [1000, 5000, 10000, 15000, 21097]

    /// Returns the short name of a distance, for example `5K` or `Half`.
    public static func label(distanceM: Int) -> String {
        switch distanceM {
        case 21097, 21098: return "Half"
        case 42195: return "Marathon"
        case let meters where meters % 1000 == 0: return "\(meters / 1000)K"
        default: return "\(distanceM) m"
        }
    }

    /// Returns the `limit` fastest efforts, fastest first. Equal times keep the earlier date first.
    public static func ranked(_ records: [EffortRecord], limit: Int = 5) -> [RankedEffort] {
        let valid = records.filter { $0.elapsedSeconds.isFinite && $0.elapsedSeconds > 0 }
        let sorted = valid.sorted { lhs, rhs in
            lhs.elapsedSeconds == rhs.elapsedSeconds ? lhs.date < rhs.date : lhs.elapsedSeconds < rhs.elapsedSeconds
        }
        guard let best = sorted.first?.elapsedSeconds else { return [] }
        return sorted.prefix(max(0, limit)).enumerated().map { index, record in
            RankedEffort(
                rank: index + 1,
                record: record,
                gapSeconds: record.elapsedSeconds - best,
                barFraction: best / record.elapsedSeconds
            )
        }
    }

    /// Returns every effort by date, oldest first, with the fastest time up to that date.
    public static func progression(_ records: [EffortRecord]) -> [ProgressionPoint] {
        let valid = records.filter { $0.elapsedSeconds.isFinite && $0.elapsedSeconds > 0 }
        let sorted = valid.sorted { lhs, rhs in
            lhs.date == rhs.date ? lhs.elapsedSeconds < rhs.elapsedSeconds : lhs.date < rhs.date
        }
        var best = Double.infinity
        return sorted.map { record in
            let isRecord = record.elapsedSeconds < best
            best = min(best, record.elapsedSeconds)
            return ProgressionPoint(record: record, bestSoFar: best, isRecord: isRecord)
        }
    }

    /// Returns only the efforts that set a new fastest time, oldest first.
    public static func recordSteps(_ records: [EffortRecord]) -> [ProgressionPoint] {
        progression(records).filter(\.isRecord)
    }
}
