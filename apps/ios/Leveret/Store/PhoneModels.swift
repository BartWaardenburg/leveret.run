import Foundation
import LeveretCore

// The phone keeps its own Codable copies of the API documents. The JSON keys match
// `packages/contract/openapi.json`, and every nullable field of the contract is an optional here.
// The generated types of `LeveretAPI` refuse unknown keys, so a new key of the server breaks them.
// These copies ignore an unknown key.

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
    /// The critical power of the day of the run on the scale of its power source, or `nil` without one.
    var cpWatts: Double?
    var family: RecordingFamily?
    var title: String?
    var shoeId: String?
    var effort: Int?
    var note: String?
    var surface: RunSurfaceChoice?
    var decouplingPct: Double?
    var efficiencyWPerBpm: Double?
    /// The training load, or `nil` from a server that sends only the load of each day.
    var load: Double?
    /// What `load` comes from, or `nil` from an older server.
    var loadBasis: RunLoadBasis?
    /// The device that measured the power, or `nil` from an older server.
    var powerSource: RunPowerSource?
    /// `true` for a race. `nil` for a run from an older cache.
    var isRace: Bool?
    /// Who set `isRace`, or `nil` from an older server.
    var raceMark: RaceMark?
    /// The scheduled run that this run completed.
    var scheduledRunId: String?
    /// The calendar day of the start in `timeZone` as `yyyy-MM-dd`. A run from an older cache has none.
    var localDate: String?
    /// The IANA time zone of the run.
    var timeZone: String?
    var signature64: RunSignature
    var bestPowers: [PowerCurvePoint]
    var changeSeq: Int
    /// `true` for a run with a best power or a step that the server could not read. The phone sets it from the list of runs.
    var isIncomplete: Bool?

    var startDate: Date { Date(timeIntervalSince1970: Double(startedAt) / 1000) }
    /// The day of the start. The API files the load of the run under `localDate`, so the kilometers and the load agree.
    var day: String { localDate ?? IsoDay.string(from: startDate) }
    var paceSecPerKm: Double? { RunFormat.averagePace(meters: distanceM, seconds: Double(durationSec), meanSpeedMps: averageSpeedMps) }
    /// The load with the mark of an estimate, or `nil` without a load.
    var loadValue: LoadValue? { load.map { LoadValue($0, isEstimate: isEstimatedLoad) } }
    /// The race choice of the runner. An older server knows only yes and no.
    var raceChoice: RaceChoice { raceMark == .automatic ? .automatic : isRace == true ? .yes : .no }
    /// `true` when the load comes from the critical power of the other power source.
    var isEstimatedLoad: Bool { loadBasis == .otherSource }

    /// `true` when the power of this run is on the scale of the `active` source. A run without a source counts.
    func isOnScale(of active: RecordingPowerSource?) -> Bool { (powerSource ?? .unknown).isOnScale(of: active) }

    /// Returns this run with the fields that the runner can edit from `other`.
    func withEdits(of other: RunRecord) -> RunRecord {
        var run = self
        run.title = other.title
        run.family = other.family
        run.shoeId = other.shoeId
        run.effort = other.effort
        run.note = other.note
        run.surface = other.surface
        run.isRace = other.isRace
        run.raceMark = other.raceMark
        run.powerSource = other.powerSource
        return run
    }

    /// The run without the values that the runner edits, the link to the plan and the change sequence: only its measured values.
    var measured: RunRecord {
        var run = self
        (run.title, run.family, run.shoeId, run.effort, run.note, run.surface) = (nil, nil, nil, nil, nil, nil)
        (run.isRace, run.raceMark) = (nil, nil)
        run.scheduledRunId = nil
        // A new critical power changes the scale of the powers and not the powers.
        run.cpWatts = nil
        run.changeSeq = 0
        run.isIncomplete = nil
        return run
    }

    /// `true` when both have the same recorded range. A trim gives another one.
    func hasSameRange(as other: RunRecord) -> Bool {
        startedAt == other.startedAt && durationSec == other.durationSec && distanceM == other.distanceM
    }

    /// This run with each best power that only `earlier` has. After a trim, the earlier values are of another range.
    func completed(from earlier: RunRecord?) -> RunRecord {
        guard let earlier, hasSameRange(as: earlier) else { return self }
        let held = Set(bestPowers.map(\.durationSec))
        let missing = earlier.bestPowers.filter { !held.contains($0.durationSec) }
        guard !missing.isEmpty else { return self }
        var run = self
        run.bestPowers = (bestPowers + missing).sorted { $0.durationSec < $1.durationSec }
        return run
    }

    /// One text for the values of `runs` that a prediction follows from: the measured values and the race marks.
    static func predictionDigest(_ runs: [RunRecord]) -> String {
        PredictionFacts.digest(ofRuns: runs.map { run in
            let powers = run.bestPowers.map { "\($0.durationSec):\($0.watts)" }.joined(separator: ",")
            let values = [run.averagePowerW, run.maxPowerW, run.averageSpeedMps, run.elevationGainM].map { $0.map { "\($0)" } ?? "-" }
            return "\(run.id) \(run.startedAt) \(run.day) \(run.durationSec) \(run.distanceM) \(values.joined(separator: " ")) \(powers) \(run.isRace == true) \((run.powerSource ?? .unknown).rawValue)"
        })
    }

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

    /// The columns for the summary models of `LeveretCore`.
    var samples: RunSampleSet {
        RunSampleSet(
            elapsedSec: elapsedSec, powerW: powerW, heartRateBpm: heartRateBpm, speedMps: speedMps,
            altitudeM: altitudeM, distanceM: distanceM
        )
    }

    /// The samples on one index for the map and the chart.
    var track: RouteTrack {
        RouteTrack(
            elapsedSec: elapsedSec.map(Double.init), powerW: powerW, heartRateBpm: heartRateBpm, speedMps: speedMps, elevationM: altitudeM,
            distanceM: distanceM,
            positions: zip(lat, lon).map { lat, lon in lat.flatMap { lat in lon.map { GeoPoint(lat: lat, lon: $0) } } }
        )
    }

    /// The route points of the samples that have a position.
    var route: [GeoPoint] {
        zip(lat, lon).compactMap { pair in
            guard let lat = pair.0, let lon = pair.1 else { return nil }
            return GeoPoint(lat: lat, lon: lon)
        }
    }
}

/// One run with its samples and its step results, from `RunDetailDocument`.
struct RunDetail: Codable, Hashable, Sendable, Identifiable {
    var run: RunRecord
    var columns: RunColumns
    /// The planned and the done values of each workout step, on the original timeline also after a trim.
    /// A run without a plan has none. Screens use `LeveretPhoneModel.stepResults(for:)`.
    var stepResults: [RunStepResult]
    /// The kept range on the original timeline, or `nil` for an untrimmed run.
    var trim: RunTrimRange?
    /// `true` when the server keeps the original samples, so a restore can undo the trim.
    var canRestore: Bool
    /// The plan of the run, or `nil` for a run without a plan.
    var planned: PlannedForRun?
    /// The change of the prediction at the time of the read. Screens use `LeveretPhoneModel.predictionEffect(of:)`.
    var predictionEffect: PredictionEffect?

    init(
        run: RunRecord, columns: RunColumns, stepResults: [RunStepResult] = [], trim: RunTrimRange? = nil, canRestore: Bool = false,
        planned: PlannedForRun? = nil, predictionEffect: PredictionEffect? = nil
    ) {
        self.run = run
        self.columns = columns
        self.stepResults = stepResults
        self.trim = trim
        self.canRestore = canRestore
        self.planned = planned
        self.predictionEffect = predictionEffect
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        run = try container.decode(RunRecord.self, forKey: .run)
        columns = try container.decode(RunColumns.self, forKey: .columns)
        stepResults = try container.decodeIfPresent([RunStepResult].self, forKey: .stepResults) ?? []
        trim = try container.decodeIfPresent(RunTrimRange.self, forKey: .trim)
        canRestore = try container.decodeIfPresent(Bool.self, forKey: .canRestore) ?? false
        planned = try container.decodeIfPresent(PlannedForRun.self, forKey: .planned)
        predictionEffect = try container.decodeIfPresent(PredictionEffect.self, forKey: .predictionEffect)
    }

    var id: String { run.id }

    /// The seconds that the trim editor can reach.
    ///
    /// The server keeps the original duration to itself, so a trimmed run can only narrow its current range.
    /// A restore gives the full run back.
    var trimTimelineSec: Int {
        if let trim { return trim.endSec }
        return max(run.durationSec, columns.elapsedSec.last ?? 0)
    }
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
    /// The power source that the critical power, the load and the bests use. `auto` takes the source with the most runs.
    enum PowerSourceMode: String, Codable, Hashable, Sendable, CaseIterable {
        case auto, pod, watch

        var title: String { self == .auto ? "Automatic" : rawValue.capitalized }

        /// A mode that this build does not know reads as `auto`.
        init(from decoder: any Decoder) throws {
            self = PowerSourceMode(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .auto
        }
    }

    var distanceUnit: DistanceUnitChoice
    var powerDisplay: PowerDisplay
    var tempUnit: TempUnit
    var powerSmoothingSec: Double
    var autoPauseEasy: Bool
    var cpMode: CpMode
    var manualCpWatts: Double?
    /// The power source that `manualCpWatts` belongs to, or `nil` when the server does not know it.
    var manualCpSource: RunPowerSource?
    /// The choice of the runner, or `nil` from an older server.
    var powerSourceMode: PowerSourceMode?
    /// The IANA time zone that gives the day of a run on the server, or `nil` in the demo.
    var timeZone: String?
    /// The boundaries between the power zones in percent of the critical power, or `nil` in the demo and from an older cache.
    var zoneBoundariesPct: [Double]?
    var changeSeq: Int

    /// The boundaries of a runner who never changed them, from `DEFAULT_ZONE_BOUNDARIES_PCT` in the contract.
    static let defaultZoneBoundariesPct: [Double] = [75, 85, 93, 100]

    /// The smoothing windows in seconds that `PATCH /settings` accepts (`PowerSmoothingSec` in the contract).
    static let powerSmoothingChoices: [Double] = [3, 10, 30]

    static let defaults = SettingsRecord(
        distanceUnit: .km,
        powerDisplay: .watts,
        tempUnit: .c,
        powerSmoothingSec: 3,
        autoPauseEasy: false,
        cpMode: .auto,
        manualCpWatts: nil,
        powerSourceMode: .auto,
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

extension FitnessPoint {
    init(_ day: FitnessModel.Day) {
        self.init(date: day.date, load: day.load, fitness: day.fitness, fatigue: day.fatigue, form: day.form)
    }

    /// The point for `FitnessModel`.
    var day: FitnessModel.Day {
        FitnessModel.Day(date: date, load: load, fitness: fitness, fatigue: fatigue, form: form)
    }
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
    /// The active power source, which `latestCpWatts` belongs to. `nil` from an older server or without a known source.
    var powerSource: RunPowerSource?
    var series: [FitnessPoint]
    var cpHistory: [CpHistoryPoint]
    /// The runs whose load or day the server could not read. The series can lack their load.
    var unreadableIds: [String]?
    /// The runs whose critical power or power curve the server could not read.
    var unreadableCpIds: [String]?
    /// The change number of the store at this read, or `nil` from an older server.
    var changeSeq: Int?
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

/// The elevation profile of a route, from `ElevationProfile`: two columns of the same length, in meters.
struct RouteElevation: Codable, Hashable, Sendable {
    /// `terrain`, `file` or `synthetic`, or `nil` when the answer names none.
    var source: String?
    var distanceM: [Double]
    var elevationM: [Double]

    /// `false` for the invented profile of a server without terrain data.
    var isMeasured: Bool { source != "synthetic" }
}

/// A saved route, from `SavedRoute`.
struct RouteRecord: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var name: String
    var distanceM: Double
    /// `nil` when no terrain or file data gives the climb.
    var elevationGainM: Double?
    var shape: RouteShapeChoice
    var surfaceBreakdown: [BreakdownShare]
    var waytypeBreakdown: [BreakdownShare]
    var polyline: String
    var changeSeq: Int
    /// The elevation profile, or `nil` for a route without one and for a route from an older cache.
    var elevation: RouteElevation?

    var points: [GeoPoint] { RoutePolyline.decode(polyline) }

    /// The points and the measured elevation of the route on one index.
    var track: RouteTrack {
        let profile = elevation.flatMap { $0.isMeasured ? $0 : nil }
        return RouteTrack(line: points, profileDistanceM: profile?.distanceM ?? [], profileElevationM: profile?.elevationM ?? [])
    }
}

/// One attempt of a stretch, from `StretchAttempt`.
struct StretchAttemptRecord: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var stretchId: String
    var runId: String
    var date: String
    var elapsedSeconds: Double
}

/// How far the server is with the search for the attempts of a stretch, from `StretchMatching`.
enum StretchMatching: String, Codable, Hashable, Sendable {
    /// The stretch has no GPS line, so the server cannot search.
    case none
    case pending, done

    /// The words for a search that has not found all attempts, or `nil` after the search.
    var notice: String? {
        switch self {
        case .none: "No GPS line"
        case .pending: "Searching runs"
        case .done: nil
        }
    }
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
    /// `true` for a stretch with an attempt that the server could not read. The phone sets it from the list of stretches.
    var isIncomplete: Bool?
    /// An older server does not send it.
    var matching: StretchMatching?
    /// The time of the archive in milliseconds since 1970, or `nil` for a stretch in use.
    var archivedAt: Int?

    var bestSeconds: Double? { attempts.map(\.elapsedSeconds).filter { $0 > 0 }.min() }

    var newestFirst: [StretchAttemptRecord] { attempts.sorted { ($0.date, $0.id) > ($1.date, $1.id) } }

    /// The attempts of the last 90 days. The window ends at the newest attempt.
    var recentAttempts: [StretchAttemptRecord] {
        guard let newest = attempts.map(\.date).max(), let from = IsoDay.adding(-90, to: newest) else { return [] }
        return newestFirst.filter { $0.date >= from }
    }

    /// The mean time of the recent attempts.
    var averageSeconds: Double? {
        let recent = recentAttempts
        return recent.isEmpty ? nil : recent.reduce(0) { $0 + $1.elapsedSeconds } / Double(recent.count)
    }
}

/// An item that the runner can give another name.
enum NamedItem: Hashable, Sendable, Identifiable {
    case route(RouteRecord)
    case stretch(StretchRecord)

    var id: String {
        switch self {
        case let .route(route): route.id
        case let .stretch(stretch): stretch.id
        }
    }

    var name: String {
        switch self {
        case let .route(route): route.name
        case let .stretch(stretch): stretch.name
        }
    }

    var changeSeq: Int {
        switch self {
        case let .route(route): route.changeSeq
        case let .stretch(stretch): stretch.changeSeq
        }
    }

    func renamed(_ name: String) -> NamedItem {
        switch self {
        case var .route(route):
            route.name = name
            return .route(route)
        case var .stretch(stretch):
            stretch.name = name
            return .stretch(stretch)
        }
    }
}

/// The paired watch after `POST /auth/watch/claim`.
struct WatchLink: Codable, Hashable, Sendable {
    var deviceId: String
    var deviceLabel: String
    /// The end of the pairing in milliseconds since 1970, or `nil` for a pairing that this phone did not make.
    var expiresAt: Int64?
}

/// The answer of the server to a claimed pairing code.
struct ClaimedWatch: Hashable, Sendable {
    var deviceId: String
    var deviceLabel: String
    /// The end of the pairing in milliseconds since 1970.
    var expiresAt: Int64

    var link: WatchLink { WatchLink(deviceId: deviceId, deviceLabel: deviceLabel, expiresAt: expiresAt) }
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

/// Who decides if a run is a race. A mark that this build does not know reads as `chosen`.
enum RaceMark: String, Codable, Hashable, Sendable {
    /// The goal race decides.
    case automatic
    case chosen

    init(from decoder: any Decoder) throws {
        self = RaceMark(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .chosen
    }
}

/// The race choice for a run.
enum RaceChoice: Hashable, Sendable, CaseIterable {
    case automatic, yes, no

    var title: String {
        switch self {
        case .automatic: "Automatic"
        case .yes: "Yes"
        case .no: "No"
        }
    }
}

/// The changes of a run for `PATCH /runs/:id`.
///
/// An `unchanged` field leaves out its key, so the server keeps the value. A `clear` field sends JSON `null`,
/// so the server removes the value.
struct RunPatch: Encodable, Hashable, Sendable {
    var title: PatchField<String> = .unchanged
    var family: PatchField<RecordingFamily> = .unchanged
    var shoeId: PatchField<String> = .unchanged
    var effort: PatchField<Int> = .unchanged
    var note: PatchField<String> = .unchanged
    var surface: PatchField<RunSurfaceChoice> = .unchanged
    /// The source that the runner gives the run. It never clears.
    var powerSource: PatchField<RunPowerSource> = .unchanged
    /// The race choice. `automatic` removes the choice of the runner. It never clears.
    var race: PatchField<RaceChoice> = .unchanged
    /// The `changeSeq` of the run that the edit starts from. The server refuses the edit when the run has another one.
    var baseChangeSeq: Int?

    /// The patch that changes `run` into the edited values. An empty title or note clears the field.
    init(
        from run: RunRecord,
        title: String?,
        family: RecordingFamily?,
        shoeId: String?,
        effort: Int?,
        note: String?,
        surface: RunSurfaceChoice?,
        powerSource: RunPowerSource? = nil,
        race: RaceChoice? = nil,
        baseChangeSeq: Int? = nil
    ) {
        self.baseChangeSeq = baseChangeSeq
        self.title = .change(from: run.title, to: Self.text(title))
        self.family = .change(from: run.family, to: family)
        self.shoeId = .change(from: run.shoeId, to: shoeId)
        self.effort = .change(from: run.effort, to: effort)
        self.note = .change(from: Self.text(run.note), to: Self.text(note))
        self.surface = .change(from: run.surface, to: surface)
        if let powerSource { self.powerSource = .change(from: run.powerSource ?? .unknown, to: powerSource) }
        if let race { self.race = .change(from: run.raceChoice, to: race) }
    }

    /// `true` when the patch changes no field.
    var isEmpty: Bool {
        title.isUnchanged && family.isUnchanged && shoeId.isUnchanged && effort.isUnchanged && note.isUnchanged && surface.isUnchanged
            && powerSource.isUnchanged && race.isUnchanged
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(patch: title, forKey: .title)
        try container.encode(patch: family, forKey: .family)
        try container.encode(patch: shoeId, forKey: .shoeId)
        try container.encode(patch: effort, forKey: .effort)
        try container.encode(patch: note, forKey: .note)
        try container.encode(patch: surface, forKey: .surface)
        try container.encode(patch: powerSource, forKey: .powerSource)
        // The server takes the mark or the choice, not both.
        if case let .set(choice) = race {
            if choice == .automatic {
                try container.encode(RaceMark.automatic, forKey: .raceMark)
            } else {
                try container.encode(choice == .yes, forKey: .isRace)
            }
        }
        try container.encodeIfPresent(baseChangeSeq, forKey: .baseChangeSeq)
    }

    private enum CodingKeys: String, CodingKey {
        case title, family, shoeId, effort, note, surface, powerSource, isRace, raceMark, baseChangeSeq
    }

    /// Returns `run` with the changes.
    func applied(to run: RunRecord) -> RunRecord {
        var copy = run
        copy.title = title.applied(to: run.title)
        copy.family = family.applied(to: run.family)
        copy.shoeId = shoeId.applied(to: run.shoeId)
        copy.effort = effort.applied(to: run.effort)
        copy.note = note.applied(to: run.note)
        copy.surface = surface.applied(to: run.surface)
        copy.powerSource = powerSource.applied(to: run.powerSource)
        switch race.applied(to: run.raceChoice) ?? run.raceChoice {
        case run.raceChoice: break
        // The server decides again if the run is a race.
        case .automatic: copy.raceMark = .automatic
        case .yes: (copy.isRace, copy.raceMark) = (true, run.raceMark.map { _ in .chosen })
        case .no: (copy.isRace, copy.raceMark) = (false, run.raceMark.map { _ in .chosen })
        }
        return copy
    }

    /// `nil` for text without a visible character.
    static func text(_ value: String?) -> String? {
        guard let value, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return value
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

/// The changes of the settings for `PATCH /settings`. A field without a change is `nil`, so a value of another device stays.
struct SettingsPatch: Encodable, Hashable, Sendable {
    var distanceUnit: DistanceUnitChoice?
    var powerDisplay: SettingsRecord.PowerDisplay?
    var tempUnit: SettingsRecord.TempUnit?
    var powerSmoothingSec: Double?
    var autoPauseEasy: Bool?
    var cpMode: SettingsRecord.CpMode?
    var manualCpWatts: Double?
    var manualCpSource: RecordingPowerSource?
    var powerSourceMode: SettingsRecord.PowerSourceMode?
    /// The `changeSeq` of the settings that the change starts from. Other stored settings conflict.
    var baseChangeSeq: Int

    /// The values of `fields` in `settings`.
    init(_ settings: SettingsRecord, _ fields: Set<SettingsRecord.Field>, baseChangeSeq: Int) {
        self.baseChangeSeq = baseChangeSeq
        func value<Value>(_ field: SettingsRecord.Field, _ value: Value?) -> Value? { fields.contains(field) ? value : nil }
        distanceUnit = value(.distanceUnit, settings.distanceUnit)
        powerDisplay = value(.powerDisplay, settings.powerDisplay)
        tempUnit = value(.tempUnit, settings.tempUnit)
        powerSmoothingSec = value(.powerSmoothing, settings.powerSmoothingSec)
        autoPauseEasy = value(.autoPause, settings.autoPauseEasy)
        cpMode = value(.cpMode, settings.cpMode)
        powerSourceMode = value(.powerSourceMode, settings.powerSourceMode)
        // The phone leaves out the source only when it does not know one. The server then gives a new value the active one.
        manualCpWatts = value(.manualCp, settings.manualCpWatts)
        manualCpSource = value(.manualCp, settings.manualCpSource?.measured)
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

/// The values that choose the map source of a route. A map loads again when one of them changes.
struct MapSourceKey: Hashable, Sendable {
    var first: GeoPoint?
    var last: GeoPoint?
    var count: Int
    /// The region of the covering pack, or `nil`.
    var pack: String?
    /// The owner of the pack folder. The folder moves when the server names the account of the session.
    var owner: String?
    /// `true` when the iPhone can draw the tiles of the server.
    var online: Bool
    var scheme: MapScheme
}
