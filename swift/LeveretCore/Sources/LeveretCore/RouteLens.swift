import Foundation

/// A value that colours the route line.
public enum RouteLens: String, CaseIterable, Hashable, Sendable, Identifiable {
    case target
    case power
    case pace
    case heartRate
    case grade

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .target: "Target"
        case .power: "Power"
        case .pace: "Pace"
        case .heartRate: "Heart rate"
        case .grade: "Grade"
        }
    }

    /// The colours of the lens from low to high. ``target`` has the order easy, in target, over, under.
    public func ramp(in theme: DesignTokens.Map.Theme) -> [UInt32] {
        switch self {
        case .target: theme.targetRamp
        case .power: theme.powerRamp
        case .pace: theme.paceRamp
        case .heartRate: theme.heartRateRamp
        case .grade: theme.gradeRamp
        }
    }
}

/// The step of a lens at each sample of a track, and the values between the steps.
public struct RouteLensBands: Hashable, Sendable {
    /// What the numbers in ``breaks`` are.
    public enum Measure: Hashable, Sendable {
        /// The steps are the sides of a target, so there are no breaks.
        case target
        case percentOfCp
        case watts
        case metersPerSecond
        case beatsPerMinute
        case gradePercent
    }

    /// One step of the legend: a colour with its name.
    public struct Step: Hashable, Sendable {
        public let colour: UInt32
        public let name: String
        /// `true` for a step that the map draws as a dashed line.
        public let isDashed: Bool
    }

    public let lens: RouteLens
    public let measure: Measure
    /// The step at each sample, from 0, or `nil` for a sample without a value.
    public let bands: [Int?]
    /// The values between the steps, in ascending order. A value on a break belongs to the higher step. For a grade, see ``gradeBand(_:)``.
    public let breaks: [Double]

    /// The grades between the grade steps, in percent.
    public static let gradeBreaks = [-5.0, -2.0, 2.0, 5.0]
    /// The speed at and under which a runner stands still and has no pace, in meters per second.
    public static let standstillMps = 0.5

    /// The colour at each sample. A sample without a value has the easy tone.
    public func colours(in theme: DesignTokens.Map.Theme) -> [UInt32] {
        let ramp = lens.ramp(in: theme)
        return bands.map { band in band.map { ramp[$0] } ?? theme.easy }
    }

    /// The tone at each sample. It gives the line its width, and the dashes of a step under its target.
    public var tones: [MapRouteTone] {
        let targetTones: [MapRouteTone] = [.easy, .inTarget, .over, .under]
        return bands.map { band in band.map { lens == .target ? targetTones[$0] : .run } ?? .easy }
    }

    /// The step of `grade` in percent, from 0 for a steep descent to 4 for a steep climb.
    ///
    /// A grade on a break belongs to the step nearer to level, so -5 and 5 have steps of the same strength.
    public static func gradeBand(_ grade: Double) -> Int {
        gradeBreaks.count { $0 < 0 ? grade >= $0 : grade > $0 }
    }

    // MARK: The lenses

    /// The sides of the target from the tone at each sample, or `nil` when no step has a power target.
    ///
    /// A work step without a target or without a measured power has no side, so its samples have no step.
    public static func target(_ tones: [MapRouteTone]) -> RouteLensBands? {
        guard tones.contains(where: { [.inTarget, .over, .under].contains($0) }) else { return nil }
        return RouteLensBands(lens: .target, measure: .target, bands: tones.map { tone in
            switch tone {
            case .easy: 0
            case .inTarget: 1
            case .over: 2
            case .under: 3
            case .run, .route: nil
            }
        }, breaks: [])
    }

    /// The power zones, or `nil` for a track without power.
    ///
    /// `zoneBoundariesPct` are the boundaries of the settings in percent of `cpWatts`. Without four ascending boundaries, or
    /// without a critical power, the steps are the fifths of this run.
    public static func power(_ track: RouteTrack, cpWatts: Double?, zoneBoundariesPct: [Double]) -> RouteLensBands? {
        let watts = track.mean(track.powerW)
        let isRising = zip(zoneBoundariesPct, zoneBoundariesPct.dropFirst()).allSatisfy { $0 < $1 }
        guard let cpWatts, cpWatts > 0, zoneBoundariesPct.count == 4, isRising else { return fifths(.power, .watts, watts) }
        guard watts.contains(where: { $0 != nil }) else { return nil }
        let shares = watts.map { $0.map { $0 / cpWatts * 100 } }
        return RouteLensBands(lens: .power, measure: .percentOfCp, bands: bands(shares, zoneBoundariesPct), breaks: zoneBoundariesPct)
    }

    /// The fifths of the pace of this run from slow to fast, or `nil` for a track without speed.
    public static func pace(_ track: RouteTrack) -> RouteLensBands? {
        fifths(.pace, .metersPerSecond, track.mean(track.speedMps).map { $0.flatMap { $0 > standstillMps ? $0 : nil } })
    }

    /// The fifths of the heart rate of this run, or `nil` for a track without heart rate.
    public static func heartRate(_ track: RouteTrack) -> RouteLensBands? {
        fifths(.heartRate, .beatsPerMinute, track.mean(track.heartRateBpm))
    }

    /// The grade steps, or `nil` for a track without elevation.
    public static func grade(_ track: RouteTrack) -> RouteLensBands? {
        guard track.gradePct.contains(where: { $0 != nil }) else { return nil }
        return RouteLensBands(lens: .grade, measure: .gradePercent, bands: track.gradePct.map { $0.map(gradeBand) }, breaks: gradeBreaks)
    }

    /// The fifths of `values`. Values that are all equal have no order, so they give `nil`.
    private static func fifths(_ lens: RouteLens, _ measure: Measure, _ values: [Double?]) -> RouteLensBands? {
        let sorted = values.compactMap { $0 }.sorted()
        guard let least = sorted.first, let greatest = sorted.last, least < greatest else { return nil }
        let breaks = (1...4).map { sorted[min(sorted.count - 1, sorted.count * $0 / 5)] }
        return RouteLensBands(lens: lens, measure: measure, bands: bands(values, breaks), breaks: breaks)
    }

    private static func bands(_ values: [Double?], _ breaks: [Double]) -> [Int?] {
        values.map { value in value.map { value in breaks.count { value >= $0 } } }
    }

    // MARK: Stretches

    /// A part of a track with one step of the lens, in meters from the start.
    public struct Stretch: Hashable, Sendable {
        public let fromM: Double
        public let toM: Double
        public let band: Int?
    }

    /// The parts of `track` with one step each, for a chart over the distance. They have the same borders as the lines on the map.
    public func stretches(of track: RouteTrack) -> [Stretch] {
        guard bands.count == track.count else { return [] }
        return MapOverlay.rows(count: bands.count) { bands[$0] == bands[$1] }.compactMap { row in
            let (from, to) = (track.distanceM[row.lowerBound], track.distanceM[row.upperBound])
            return from < to ? Stretch(fromM: from, toM: to, band: bands[row.upperBound]) : nil
        }
    }

    // MARK: Legend

    /// The text of each break without its unit, for example `75` or `4:52`. `watts` gives the text of a power.
    public func breakTexts(unit: DistanceUnitChoice, watts: (Double) -> String = RunFormat.whole) -> [String] {
        breaks.map { value in
            switch measure {
            case .target, .percentOfCp, .beatsPerMinute, .gradePercent: RunFormat.shown(value, digits: 0)
            case .watts: watts(value)
            case .metersPerSecond: RunFormat.pace(secondsPerKm: 1000 / value, unit: unit)
            }
        }
    }

    /// The legend from low to high. Each name is a whole range, for example `Under 75`, `75 to 90` and `Over 110`.
    public func steps(in theme: DesignTokens.Map.Theme, unit: DistanceUnitChoice, watts: (Double) -> String = RunFormat.whole) -> [Step] {
        let ramp = lens.ramp(in: theme)
        guard measure != .target else {
            return zip(ramp, ["Easy", "In target", "Over", "Under"]).map { Step(colour: $0, name: $1, isDashed: $1 == "Under") }
        }
        let texts = breakTexts(unit: unit, watts: watts)
        let words = measure == .metersPerSecond ? (low: "Slower than", high: "Faster than") : (low: "Under", high: "Over")
        return ramp.enumerated().map { index, colour in
            let name = index == 0 ? "\(words.low) \(texts[0])"
                : index == texts.count ? "\(words.high) \(texts[index - 1])" : "\(texts[index - 1]) to \(texts[index])"
            return Step(colour: colour, name: name, isDashed: false)
        }
    }
}
