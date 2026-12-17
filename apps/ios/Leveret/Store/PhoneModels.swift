import Foundation
import LeveretAPI
import LeveretCore

// The phone keeps its own Codable copies of the API documents. The JSON keys match
// `packages/contract/openapi.json`, and every nullable field of the contract is an optional here.
// The generated types of `LeveretAPI` leave out the nullable fields and refuse unknown keys,
// so they cannot decode these documents.

/// The surface of a run.
enum RunSurfaceChoice: String, Codable, Hashable, Sendable, CaseIterable, Identifiable {
    case road, trail, track, treadmill, mixed
    var id: String { rawValue }
    var title: String { rawValue.capitalized }
}

/// The run signature: 64 pace values and 64 heart rate values.
struct RunSignature: Codable, Hashable, Sendable {
    var paceSecPerKm: [Double?]
    var heartRateBpm: [Double?]
}

/// One run of the run list, from `RunSummary`.
struct RunRecord: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var sourceId: String
    var filename: String
    /// The start in milliseconds since 1970.
    var startedAt: Int64
    var durationSec: Int
    var distanceM: Double
    var averagePowerW: Double?
    var maxPowerW: Double?
    var averageHeartRateBpm: Double?
    var maxHeartRateBpm: Double?
    var averageSpeedMps: Double?
    var averageCadenceSpm: Double?
    var elevationGainM: Double?
    var strydCpWatts: Double?
    var family: RecordingFamily?
    var title: String?
    var shoeId: String?
    var effort: Int?
    var note: String?
    var surface: RunSurfaceChoice?
    var decouplingPct: Double?
    var efficiencyWPerBpm: Double?
    var signature64: RunSignature
    var bestPowers: [PowerCurvePoint]
    var changeSeq: Int

    var startDate: Date { Date(timeIntervalSince1970: Double(startedAt) / 1000) }
    var day: String { IsoDay.string(from: startDate) }
    var paceSecPerKm: Double? { RunFormat.secondsPerKm(meters: distanceM, seconds: Double(durationSec)) }

    /// The title for a person, with the rule of `runTitle` in `apps/web/src/app/format.ts`.
    ///
    /// A title that the runner set wins. A file name that a person chose stays without its extension.
    /// A file name of a device becomes the part of the day and the family, such as `Morning reps`.
    var displayTitle: String {
        if let title, !title.isEmpty { return title }
        if let stem = Self.personStem(filename) { return stem }
        let familyWord = family?.title.lowercased() ?? "run"
        return "\(Self.dayPart(startDate)) \(familyWord)"
    }

    private static func personStem(_ filename: String) -> String? {
        let lower = filename.lowercased()
        guard !lower.hasSuffix(".lvrr") else { return nil }
        var stem = filename
        for suffix in [".fit", ".gpx", ".tcx", ".csv"] where lower.hasSuffix(suffix) {
            stem = String(filename.dropLast(suffix.count))
        }
        let words = stem
            .replacingOccurrences(of: "_", with: " ")
            .replacingOccurrences(of: "-", with: " ")
            .split(separator: " ")
            .joined(separator: " ")
        let hasLetters = words.unicodeScalars.contains { CharacterSet.letters.contains($0) }
        let machineMade = words.isEmpty || !hasLetters || words.hasPrefix("run ") || words.allSatisfy { $0.isHexDigit || $0 == " " }
        guard !machineMade else { return nil }
        return words == words.lowercased() ? words.prefix(1).uppercased() + words.dropFirst() : words
    }

    private static func dayPart(_ date: Date) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC") ?? .current
        let hour = calendar.component(.hour, from: date)
        switch hour {
        case 5..<12: return "Morning"
        case 12..<17: return "Afternoon"
        case 17..<22: return "Evening"
        default: return "Night"
        }
    }
}

/// The 1 Hz sample columns of a run. A missing column decodes as an empty array.
struct RunColumns: Codable, Hashable, Sendable {
    var elapsedSec: [Int]
    var powerW: [Double?]
    var heartRateBpm: [Double?]
    var speedMps: [Double?]
    var altitudeM: [Double?]
    var distanceM: [Double?]
    var lat: [Double?]
    var lon: [Double?]

    init(
        elapsedSec: [Int],
        powerW: [Double?] = [],
        heartRateBpm: [Double?] = [],
        speedMps: [Double?] = [],
        altitudeM: [Double?] = [],
        distanceM: [Double?] = [],
        lat: [Double?] = [],
        lon: [Double?] = []
    ) {
        self.elapsedSec = elapsedSec
        self.powerW = powerW
        self.heartRateBpm = heartRateBpm
        self.speedMps = speedMps
        self.altitudeM = altitudeM
        self.distanceM = distanceM
        self.lat = lat
        self.lon = lon
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        elapsedSec = try container.decode([Int].self, forKey: .elapsedSec)
        powerW = try container.decodeIfPresent([Double?].self, forKey: .powerW) ?? []
        heartRateBpm = try container.decodeIfPresent([Double?].self, forKey: .heartRateBpm) ?? []
        speedMps = try container.decodeIfPresent([Double?].self, forKey: .speedMps) ?? []
        altitudeM = try container.decodeIfPresent([Double?].self, forKey: .altitudeM) ?? []
        distanceM = try container.decodeIfPresent([Double?].self, forKey: .distanceM) ?? []
        lat = try container.decodeIfPresent([Double?].self, forKey: .lat) ?? []
        lon = try container.decodeIfPresent([Double?].self, forKey: .lon) ?? []
    }

    /// The route points of the samples that have a position.
    var route: [GeoPoint] {
        zip(lat, lon).compactMap { pair in
            guard let lat = pair.0, let lon = pair.1 else { return nil }
            return GeoPoint(lat: lat, lon: lon)
        }
    }
}

/// One run with its samples, from `RunDetailDocument`.
struct RunDetail: Codable, Hashable, Sendable {
    var run: RunRecord
    var columns: RunColumns
}

/// A run of the plan: a prepared run from the server or a workout from the catalogue.
struct PlannedRun: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var name: String
    /// The day as `yyyy-MM-dd`.
    var date: String
    var family: RecordingFamily?
    var steps: [PreparedStep]
    /// `true` for a prepared run of the server, which the watch reads from `GET /runs/next`.
    var isOnServer: Bool

    var plannedSeconds: Double { WorkoutStripLayout.seconds(steps).reduce(0, +) }
}

/// A shoe, from `Shoe`.
struct ShoeRecord: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var brand: String
    var model: String
    var customName: String?
    var startingKm: Double
    var limitKm: Double?
    var loggedKm: Double
    var defaultFamilies: [RecordingFamily]
    var retiredAt: Int64?
    var changeSeq: Int

    var name: String { (customName?.isEmpty == false ? customName : nil) ?? "\(brand) \(model)" }
    var totalKm: Double { startingKm + loggedKm }
    var isRetired: Bool { retiredAt != nil }
    /// The used share of the limit, from 0 to 1, or `nil` without a limit.
    var wear: Double? { limitKm.map { $0 > 0 ? min(1, totalKm / $0) : 0 } }
}

/// The settings of the runner, from `UserSettings`.
struct SettingsRecord: Codable, Hashable, Sendable {
    enum PowerDisplay: String, Codable, Hashable, Sendable, CaseIterable { case watts, percentCp = "percent_cp" }
    enum TempUnit: String, Codable, Hashable, Sendable, CaseIterable { case c, f }
    enum CpMode: String, Codable, Hashable, Sendable, CaseIterable { case auto, manual }

    var distanceUnit: DistanceUnitChoice
    var powerDisplay: PowerDisplay
    var tempUnit: TempUnit
    var powerSmoothingSec: Double
    var autoPauseEasy: Bool
    var cpMode: CpMode
    var manualCpWatts: Double?
    var changeSeq: Int

    static let defaults = SettingsRecord(
        distanceUnit: .km,
        powerDisplay: .watts,
        tempUnit: .c,
        powerSmoothingSec: 3,
        autoPauseEasy: false,
        cpMode: .auto,
        manualCpWatts: nil,
        changeSeq: 0
    )
}

/// One day of the fitness series, from `FitnessDailyPoint`.
struct FitnessPoint: Codable, Hashable, Sendable {
    var date: String
    var load: Double
    var fitness: Double
    var fatigue: Double
    var form: Double
}

/// One critical power estimate, from `CpHistoryEntry`.
struct CpHistoryPoint: Codable, Hashable, Sendable {
    var date: String
    var leveretCpWatts: Double?
    var strydCpWatts: Double?
    var runId: String
}

/// The fitness report, from `FitnessReportDocument`.
struct FitnessReport: Codable, Hashable, Sendable {
    var latestCpWatts: Double?
    var series: [FitnessPoint]
    var cpHistory: [CpHistoryPoint]
}

/// The best efforts of one distance, from `DistanceRecords`.
struct DistanceRecordSet: Codable, Hashable, Sendable {
    var distanceM: Int
    var allTime: [EffortRecord]
    var currentYear: [EffortRecord]
}

/// The best efforts of the runner, from `RecordsDocument`.
struct RecordsReport: Codable, Hashable, Sendable {
    var year: Int
    var distances: [DistanceRecordSet]
}

/// One share of a route breakdown, from `RouteBreakdownEntry`.
struct BreakdownShare: Codable, Hashable, Sendable {
    var label: String
    var pct: Double
}

/// The shape of a route.
enum RouteShapeChoice: String, Codable, Hashable, Sendable {
    case loop
    case outAndBack = "out_and_back"
    case pointToPoint = "point_to_point"

    var title: String {
        switch self {
        case .loop: "Loop"
        case .outAndBack: "Out and back"
        case .pointToPoint: "Point to point"
        }
    }
}

/// A saved route, from `SavedRoute`.
struct RouteRecord: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var name: String
    var distanceM: Double
    var elevationGainM: Double
    var shape: RouteShapeChoice
    var surfaceBreakdown: [BreakdownShare]
    var waytypeBreakdown: [BreakdownShare]
    var polyline: String
    var changeSeq: Int

    var points: [GeoPoint] { RoutePolyline.decode(polyline) }
}

/// One attempt of a stretch, from `StretchAttempt`.
struct StretchAttemptRecord: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var stretchId: String
    var runId: String
    var date: String
    var elapsedSeconds: Double
}

/// A personal stretch, from `PersonalStretch`.
struct StretchRecord: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var name: String
    var routeId: String?
    var distanceM: Double
    var elevationGainM: Double
    var avgGradePct: Double
    var attempts: [StretchAttemptRecord]
    var changeSeq: Int

    var bestSeconds: Double? { attempts.map(\.elapsedSeconds).filter { $0 > 0 }.min() }
}

/// The paired watch after `POST /auth/watch/claim`.
struct WatchLink: Codable, Hashable, Sendable {
    var deviceId: String
    var deviceLabel: String
    /// The end of the pairing in milliseconds since 1970.
    var expiresAt: Int64
}

/// One entry of the sync log in the Sync and Data center.
struct SyncEvent: Codable, Hashable, Sendable, Identifiable {
    enum Kind: String, Codable, Hashable, Sendable {
        case refreshed, imported, duplicate, failed, edited, deleted
    }

    var id: String
    var at: Date
    var kind: Kind
    var text: String
}

/// The recovery values of one morning from Apple Health.
struct RecoveryDay: Codable, Hashable, Sendable {
    var date: String
    var sleepHours: Double
    var restingHeartRate: Double
    var hrvMs: Double
}

/// The plan edits that only the phone holds: moves, skips and workouts from the catalogue.
struct PlanEdits: Codable, Hashable, Sendable {
    /// The skipped days as `yyyy-MM-dd`.
    var skipped: Set<String> = []
    /// The moved runs: the identifier of a planned run and its new day.
    var movedTo: [String: String] = [:]
    /// The workouts from the catalogue, on their days.
    var added: [PlannedRun] = []
}

/// The changes of a run for `PATCH /runs/:id`. A field that is `nil` stays as it is.
struct RunPatch: Encodable, Hashable, Sendable {
    var title: String?
    var family: RecordingFamily?
    var shoeId: String?
    var effort: Int?
    var note: String?
    var surface: RunSurfaceChoice?

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(title, forKey: .title)
        try container.encodeIfPresent(family, forKey: .family)
        try container.encodeIfPresent(shoeId, forKey: .shoeId)
        try container.encodeIfPresent(effort, forKey: .effort)
        try container.encodeIfPresent(note, forKey: .note)
        try container.encodeIfPresent(surface, forKey: .surface)
    }

    private enum CodingKeys: String, CodingKey {
        case title, family, shoeId, effort, note, surface
    }

    /// Returns `run` with the changes.
    func applied(to run: RunRecord) -> RunRecord {
        var copy = run
        if let title { copy.title = title }
        if let family { copy.family = family }
        if let shoeId { copy.shoeId = shoeId }
        if let effort { copy.effort = effort }
        if let note { copy.note = note }
        if let surface { copy.surface = surface }
        return copy
    }
}

/// The changes of a shoe for `PATCH /shoes/:id`. A field that is `nil` stays as it is.
struct ShoePatch: Encodable, Hashable, Sendable {
    var customName: String?
    var limitKm: Double?
    var retiredAt: Int64?

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(customName, forKey: .customName)
        try container.encodeIfPresent(limitKm, forKey: .limitKm)
        try container.encodeIfPresent(retiredAt, forKey: .retiredAt)
    }

    private enum CodingKeys: String, CodingKey {
        case customName, limitKm, retiredAt
    }
}

/// The changes of the settings for `PATCH /settings`.
struct SettingsPatch: Encodable, Hashable, Sendable {
    var distanceUnit: DistanceUnitChoice
    var powerDisplay: SettingsRecord.PowerDisplay
    var tempUnit: SettingsRecord.TempUnit
    var powerSmoothingSec: Double
    var autoPauseEasy: Bool
    var cpMode: SettingsRecord.CpMode
    var manualCpWatts: Double?

    init(_ settings: SettingsRecord) {
        distanceUnit = settings.distanceUnit
        powerDisplay = settings.powerDisplay
        tempUnit = settings.tempUnit
        powerSmoothingSec = settings.powerSmoothingSec
        autoPauseEasy = settings.autoPauseEasy
        cpMode = settings.cpMode
        manualCpWatts = settings.cpMode == .manual ? settings.manualCpWatts : nil
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(distanceUnit, forKey: .distanceUnit)
        try container.encode(powerDisplay, forKey: .powerDisplay)
        try container.encode(tempUnit, forKey: .tempUnit)
        try container.encode(powerSmoothingSec, forKey: .powerSmoothingSec)
        try container.encode(autoPauseEasy, forKey: .autoPauseEasy)
        try container.encode(cpMode, forKey: .cpMode)
        try container.encodeIfPresent(manualCpWatts, forKey: .manualCpWatts)
    }

    private enum CodingKeys: String, CodingKey {
        case distanceUnit, powerDisplay, tempUnit, powerSmoothingSec, autoPauseEasy, cpMode, manualCpWatts
    }
}

extension RecordingFamily {
    /// The name of the family for a person.
    var title: String {
        switch self {
        case .easy: "Easy"
        case .reps: "Reps"
        case .long: "Long"
        case .steadyHard: "Steady hard"
        case .test: "Test"
        }
    }
}

extension PlannedRun {
    /// Converts a prepared run of the generated client.
    init(prepared run: Components.Schemas.PreparedRun) {
        id = run.id
        name = run.name
        date = run.date
        family = run.family.flatMap { RecordingFamily(rawValue: $0.rawValue) }
        steps = run.steps.map(Self.step)
        isOnServer = true
    }

    private static func step(_ step: Components.Schemas.PreparedStep) -> PreparedStep {
        let kind: PreparedStepKind
        switch step.kind {
        case .warmUp: kind = .warmUp
        case .work: kind = .work
        case .recovery: kind = .recovery
        case .coolDown: kind = .coolDown
        }
        let end: PreparedStepEnd
        switch step.end {
        case let .TimeEnd(value): end = .time(seconds: value.seconds)
        case let .DistanceEnd(value): end = .distance(meters: value.meters)
        case .ButtonEnd: end = .button
        }
        let target: PreparedStepTarget
        switch step.target {
        case let .PowerTarget(value): target = .power(minWatts: value.minWatts, maxWatts: value.maxWatts)
        case let .PaceTarget(value):
            target = .pace(minSecondsPerKilometer: value.minSecondsPerKilometer, maxSecondsPerKilometer: value.maxSecondsPerKilometer)
        case let .HeartRateTarget(value):
            target = .heartRate(minBeatsPerMinute: value.minBeatsPerMinute, maxBeatsPerMinute: value.maxBeatsPerMinute)
        case .NoTarget: target = .none
        }
        return PreparedStep(name: step.name, kind: kind, end: end, target: target)
    }
}

extension RouteRecord {
    /// Converts a saved route of the generated client.
    init(saved route: Components.Schemas.SavedRoute) {
        id = route.id
        name = route.name
        distanceM = route.distanceM
        elevationGainM = route.elevationGainM
        shape = RouteShapeChoice(rawValue: route.shape.rawValue) ?? .loop
        surfaceBreakdown = route.surfaceBreakdown.map { BreakdownShare(label: $0.label, pct: $0.pct) }
        waytypeBreakdown = route.waytypeBreakdown.map { BreakdownShare(label: $0.label, pct: $0.pct) }
        polyline = route.polyline
        changeSeq = route.changeSeq
    }
}
