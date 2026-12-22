import Foundation

/// Moves the plan edits that an earlier phone build kept on the iPhone to scheduled runs on the server.
///
/// Each stored workout becomes one write with an identifier from its local identifier, so a repeat writes the same
/// runs. The edits of the runs that the server prepared itself have no scheduled run, so they are left out.
public enum PlanEditsMigration {
    /// The cache key of the stored edits.
    public static let editsKey = "plan-edits"
    /// The cache key of the marker of a finished migration.
    public static let markerKey = "plan-edits-migrated"
    /// The cache files that a new session of the same account keeps, so edits that are not on the server yet stay.
    public static let pendingKeys: Set<String> = [editsKey, markerKey]
    /// The number of days before today that the migration keeps.
    public static let daysKept = 14

    /// The edits as the earlier build stored them.
    public struct StoredEdits: Codable, Hashable, Sendable {
        /// A workout that the runner put on a day.
        public struct Added: Codable, Hashable, Sendable {
            /// `local-<workout>-<yyyy-MM-dd>`. The day is the day of the first save, also after a move.
            public var id: String
            public var date: String

            public init(id: String, date: String) {
                self.id = id
                self.date = date
            }
        }

        /// The skipped days. The mark stayed on its day when the workout moved.
        public var skipped: Set<String>
        public var movedTo: [String: String]
        public var added: [Added]
        public var routeFor: [String: String]

        public init(skipped: Set<String> = [], movedTo: [String: String] = [:], added: [Added] = [], routeFor: [String: String] = [:]) {
            self.skipped = skipped
            self.movedTo = movedTo
            self.added = added
            self.routeFor = routeFor
        }

        public init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            skipped = try container.decodeIfPresent(Set<String>.self, forKey: .skipped) ?? []
            movedTo = try container.decodeIfPresent([String: String].self, forKey: .movedTo) ?? [:]
            added = try container.decodeIfPresent([Added].self, forKey: .added) ?? []
            routeFor = try container.decodeIfPresent([String: String].self, forKey: .routeFor) ?? [:]
        }
    }

    /// The writes of a migration and the local identifiers that it cannot map.
    public struct Plan: Hashable, Sendable {
        public let operations: [ScheduledRunOperation]
        public let unknownIds: [String]
    }

    /// The answer of the server to one request.
    public enum WriteResult: Hashable, Sendable {
        case saved
        /// The server has another version of the run, or the runner deleted it.
        case conflict
        /// The server refused the request as invalid.
        case refused(String)
        /// No answer, or an answer that says nothing about the request, for example an expired session.
        case unavailable
    }

    /// The end of a migration.
    public enum Outcome: Hashable, Sendable {
        /// The edits stay as they are, and the next refresh tries again.
        case retry
        /// The migration never runs again. The edits stay on disk when the server did not take each write.
        case finished(keepsEdits: Bool, messages: [String])
    }

    /// Returns the writes for `edits`.
    ///
    /// `routeIds` are the routes on the server. A route that the server does not have is left out.
    public static func plan(_ edits: StoredEdits, today: String, routeIds: Set<String>) -> Plan {
        let first = IsoDay.adding(-daysKept, to: today) ?? today
        let skippedEntries = skippedEntries(edits)
        var operations: [ScheduledRunOperation] = []
        var unknownIds: [String] = []
        var uses: [String: Int] = [:]
        for (index, entry) in edits.added.enumerated() {
            // The same workout can be added on one day again after a move, and then two entries have one identifier.
            let use = uses[entry.id, default: 0] + 1
            uses[entry.id] = use
            let date = day(of: entry, in: edits)
            guard IsoDay.epochDay(date) != nil, date >= first else { continue }
            guard let source = source(localId: entry.id) else {
                unknownIds.append(entry.id)
                continue
            }
            operations.append(.put(
                id: identifier(localId: use == 1 ? entry.id : "\(entry.id)#\(use)"),
                ScheduledRunWrite(
                    date: date, source: source, routeId: edits.routeFor[entry.id].flatMap { routeIds.contains($0) ? $0 : nil },
                    isSkipped: skippedEntries.contains(index)
                )
            ))
        }
        return Plan(operations: operations, unknownIds: unknownIds)
    }

    /// Returns the identifier of the scheduled run of a local workout.
    public static func identifier(localId: String) -> String {
        "mig-" + SHA256.hex(Data(localId.utf8)).prefix(24)
    }

    /// Sends the writes in batches, and one by one when the server refuses a batch.
    ///
    /// The server stores all writes of a batch or none. One run that the runner deleted after an earlier migration
    /// refuses the full batch, so the single writes save the other runs. The deleted run stays deleted.
    public static func run(
        _ plan: Plan,
        isolation: isolated (any Actor)? = #isolation,
        send: ([ScheduledRunOperation]) async -> WriteResult
    ) async -> Outcome {
        var messages = plan.unknownIds.map { "Workout \($0) is not in the catalogue" }
        var keepsEdits = false
        for batch in batches(plan.operations) {
            switch await send(batch) {
            case .saved: continue
            case .unavailable: return .retry
            case .conflict, .refused: break
            }
            for operation in batch {
                switch await send([operation]) {
                case .saved: continue
                case .unavailable: return .retry
                case .conflict: messages.append("Planned run \(operation.id) changed on another device")
                case let .refused(text): messages.append(text)
                }
                keepsEdits = true
            }
        }
        return .finished(keepsEdits: keepsEdits, messages: messages)
    }

    /// The largest number of writes in one request (`MAX_SCHEDULE_OPERATIONS` in the contract).
    private static let batchSize = 200

    private static func batches(_ operations: [ScheduledRunOperation]) -> [[ScheduledRunOperation]] {
        stride(from: 0, to: operations.count, by: batchSize).map { Array(operations[$0..<min($0 + batchSize, operations.count)]) }
    }

    private static func day(of entry: StoredEdits.Added, in edits: StoredEdits) -> String {
        edits.movedTo[entry.id] ?? entry.date
    }

    /// Returns the index of the entry that each skipped day belongs to.
    ///
    /// A move left the mark on the old day. The mark goes first to a workout that is still on its first day, then to
    /// a workout that moved away from that day, and then to a workout that moved to that day.
    private static func skippedEntries(_ edits: StoredEdits) -> Set<Int> {
        let entries = edits.added.map { (first: String($0.id.suffix(10)), now: day(of: $0, in: edits)) }
        return Set(edits.skipped.compactMap { date in
            entries.firstIndex { $0.first == date && $0.now == date }
                ?? entries.lastIndex { $0.first == date }
                ?? entries.firstIndex { $0.now == date }
        })
    }

    /// Returns the template of a local identifier such as `local-easy-45-2026-12-22`.
    private static func source(localId: String) -> WorkoutSource? {
        let prefix = "local-"
        guard localId.hasPrefix(prefix), localId.count > prefix.count + 11 else { return nil }
        let workout = localId.dropFirst(prefix.count).dropLast(11)
        return templates[String(workout)].map { .template(templateId: $0.id, values: $0.values) }
    }

    private static let templates: [String: (id: String, values: [String: Double])] = [
        "easy-45": ("easy", ["minutes": 45]),
        "easy-60": ("easy", ["minutes": 60]),
        "reps-5x3": ("reps-vo2", ["count": 5, "workSeconds": 180]),
        "reps-6x800": ("reps-distance", [:]),
        "steady-3x10": ("steady-reps", [:]),
        "long-18": ("long", ["km": 18]),
        "long-24": ("long", ["km": 24]),
        "test-3-12": ("cp-test", [:]),
    ]
}
