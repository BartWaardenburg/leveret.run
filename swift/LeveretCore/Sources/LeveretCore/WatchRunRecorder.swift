import Foundation

/// One 1 Hz sample of the watch during a run.
///
/// `elapsedSec` is the moving time from the start of the run. `buttonPressed` is true only on the
/// tick when the runner pressed the lap button. A sensor without a reading gives `nil`.
public struct WatchRunSample: Hashable, Sendable, Codable {
    public let elapsedSec: Double
    public let distanceM: Double
    public let powerW: Double?
    public let heartRateBpm: Double?
    public let speedMps: Double?
    public let cadenceSpm: Double?
    public let altitudeM: Double?
    public let lat: Double?
    public let lon: Double?
    /// The horizontal accuracy of the position in meters. The journal keeps it for the route, and the recording does not.
    public let horizontalAccuracyM: Double?
    public let buttonPressed: Bool
    /// `true` with a press that ends each kind of step, and `nil` without a press.
    ///
    /// An older build wrote each press, but a press ended only a button step. Its journals do not have this
    /// field, so a replay gives the steps that the runner saw.
    public let endsAnyStep: Bool?

    public init(
        elapsedSec: Double,
        distanceM: Double,
        powerW: Double? = nil,
        heartRateBpm: Double? = nil,
        speedMps: Double? = nil,
        cadenceSpm: Double? = nil,
        altitudeM: Double? = nil,
        lat: Double? = nil,
        lon: Double? = nil,
        horizontalAccuracyM: Double? = nil,
        buttonPressed: Bool = false
    ) {
        self.elapsedSec = elapsedSec
        self.distanceM = distanceM
        self.powerW = powerW
        self.heartRateBpm = heartRateBpm
        self.speedMps = speedMps
        self.cadenceSpm = cadenceSpm
        self.altitudeM = altitudeM
        self.lat = lat
        self.lon = lon
        self.horizontalAccuracyM = horizontalAccuracyM
        self.buttonPressed = buttonPressed
        endsAnyStep = buttonPressed ? true : nil
    }

    /// A damaged accuracy gives a sample without it, because the sample itself is part of the recording.
    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        elapsedSec = try container.decode(Double.self, forKey: .elapsedSec)
        distanceM = try container.decode(Double.self, forKey: .distanceM)
        powerW = try container.decodeIfPresent(Double.self, forKey: .powerW)
        heartRateBpm = try container.decodeIfPresent(Double.self, forKey: .heartRateBpm)
        speedMps = try container.decodeIfPresent(Double.self, forKey: .speedMps)
        cadenceSpm = try container.decodeIfPresent(Double.self, forKey: .cadenceSpm)
        altitudeM = try container.decodeIfPresent(Double.self, forKey: .altitudeM)
        lat = try container.decodeIfPresent(Double.self, forKey: .lat)
        lon = try container.decodeIfPresent(Double.self, forKey: .lon)
        horizontalAccuracyM = try? container.decode(Double.self, forKey: .horizontalAccuracyM)
        buttonPressed = try container.decode(Bool.self, forKey: .buttonPressed)
        endsAnyStep = try? container.decode(Bool.self, forKey: .endsAnyStep)
    }
}

/// The planned and actual numbers of one step that the runner finished.
///
/// The step holds the samples from `startedAtSec` up to, but not including, `endedAtSec`.
/// The averages skip samples without a reading, and are `nil` when the step has no reading.
/// The distance runs from the first sample of the step to the first sample of the next step.
/// The last step ends at its own last sample. `summarizeWatchRecording` in `@leveret/ingest`
/// uses the same rule, and `packages/contract/vectors/watch-recorder-steps.json` checks both.
public struct WatchStepSummary: Hashable, Sendable {
    public let stepIndex: Int
    public let name: String
    public let kind: PreparedStepKind
    public let startedAtSec: Int
    public let endedAtSec: Int
    public let target: PreparedStepTarget
    public let actualAvgPowerW: Double?
    public let actualAvgHrBpm: Double?
    public let actualDistanceM: Double

    public init(
        stepIndex: Int,
        name: String,
        kind: PreparedStepKind,
        startedAtSec: Int,
        endedAtSec: Int,
        target: PreparedStepTarget,
        actualAvgPowerW: Double?,
        actualAvgHrBpm: Double?,
        actualDistanceM: Double
    ) {
        self.stepIndex = stepIndex
        self.name = name
        self.kind = kind
        self.startedAtSec = startedAtSec
        self.endedAtSec = endedAtSec
        self.target = target
        self.actualAvgPowerW = actualAvgPowerW
        self.actualAvgHrBpm = actualAvgHrBpm
        self.actualDistanceM = actualDistanceM
    }
}

/// The lap that is open in a run without steps, after the first press of the lap button.
public struct WatchOpenLap: Hashable, Sendable {
    /// The number of the lap, from 1.
    public let number: Int
    public let startedAtSec: Int
    public let startDistanceM: Double

    public init(number: Int, startedAtSec: Int, startDistanceM: Double) {
        self.number = number
        self.startedAtSec = startedAtSec
        self.startDistanceM = startDistanceM
    }

    /// The pace of the lap up to now in seconds per kilometer, or `nil` before ``DistanceSplitter/minimumLapMeters``.
    public func paceSecPerKm(elapsedSec: Double, distanceM: Double) -> Double? {
        let meters = distanceM - startDistanceM
        guard meters >= DistanceSplitter.minimumLapMeters else { return nil }
        return (elapsedSec - Double(startedAtSec)) / meters * 1000
    }
}

extension PreparedStep {
    /// `true` for a step that is long enough for a lap at each kilometer or mile: 30 minutes, or 6 km.
    ///
    /// The average of a shorter step, such as a rep of 20 minutes, still moves with the pace of the runner.
    public var hasAutomaticLaps: Bool {
        switch end {
        case let .time(seconds): return seconds >= 1800
        case let .distance(meters): return meters >= 6000
        case .button: return false
        }
    }
}

/// A finished run: the recording, its `LVRR` version 1 bytes and the SHA-256 of those bytes.
public struct FinishedWatchRun: Equatable, Sendable {
    public let recording: WatchRecording
    public let data: Data
    public let sha256: String
    public let steps: [WatchStepSummary]

    public init(recording: WatchRecording, data: Data, sha256: String, steps: [WatchStepSummary]) {
        self.recording = recording
        self.data = data
        self.sha256 = sha256
        self.steps = steps
    }
}

/// The identity of a run that the recorder writes into the recording header.
public struct WatchRunIdentity: Hashable, Sendable, Codable {
    public let runId: String
    public let preparedRunId: String?
    public let family: RecordingFamily?
    public let powerSource: RecordingPowerSource
    public let device: String
    /// The start of the run in milliseconds since 1970.
    public let startedAt: Int64
    /// The IANA time zone of the watch at the start, or `nil` when the watch does not know it.
    public let timeZone: String?

    public init(
        runId: String,
        preparedRunId: String?,
        family: RecordingFamily?,
        powerSource: RecordingPowerSource,
        device: String,
        startedAt: Int64,
        timeZone: String? = nil
    ) {
        self.runId = runId
        self.preparedRunId = preparedRunId
        self.family = family
        self.powerSource = powerSource
        self.device = device
        self.startedAt = startedAt
        self.timeZone = timeZone
    }

    /// A damaged plan field or time zone gives an identity without it. The run itself stays readable.
    ///
    /// The server refuses a recording with an empty time zone, so the zone must be one that the system knows.
    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        runId = try container.decode(String.self, forKey: .runId)
        preparedRunId = try? container.decode(String.self, forKey: .preparedRunId)
        family = try? container.decode(RecordingFamily.self, forKey: .family)
        powerSource = try container.decode(RecordingPowerSource.self, forKey: .powerSource)
        device = try container.decode(String.self, forKey: .device)
        startedAt = try container.decode(Int64.self, forKey: .startedAt)
        timeZone = (try? container.decode(String.self, forKey: .timeZone)).flatMap { TimeZone(identifier: $0) == nil ? nil : $0 }
    }
}

/// Records a run on the watch: it drives ``StepStateMachine`` with each 1 Hz sample, keeps the
/// sample columns, and closes a ``WatchStepSummary`` and a ``RecordingStepEvent`` for each step.
///
/// The recorder keeps one row per whole second. It ignores a sample that is not finite or that
/// falls on a second that it already has. In a run without steps, each press of the lap button closes a
/// lap, and the recording holds the laps as step events. Without a press it has no step events.
public struct WatchRunRecorder: Sendable {
    /// The columns of a recording that the recorder writes.
    public static let columnNames = [
        "elapsedSec", "powerW", "heartRateBpm", "speedMps", "cadenceSpm", "altitudeM", "distanceM", "lat", "lon",
    ]

    public let identity: WatchRunIdentity
    public let steps: [PreparedStep]
    /// The state of the step machine after the last sample.
    public private(set) var state: StepMachineState
    /// The steps that the runner finished, in order.
    public private(set) var completedSteps: [WatchStepSummary] = []
    /// The step events of the finished steps, in order.
    public private(set) var stepEvents: [RecordingStepEvent] = []
    /// The power of the last sample, or `nil` when it had no power reading.
    public private(set) var lastPowerW: Double?
    /// The average power of the samples with a power reading, or `nil` without a reading.
    /// A resume replays the journal, so the average is of the full run.
    public private(set) var averagePowerW: Double?
    private var powerSampleCount = 0.0
    /// `true` after ``finish()``. A finished recorder ignores samples.
    public private(set) var isFinished = false

    private var elapsedSec: [Int] = []
    private var powerW: [Double?] = []
    private var heartRateBpm: [Double?] = []
    private var speedMps: [Double?] = []
    private var cadenceSpm: [Double?] = []
    private var altitudeM: [Double?] = []
    private var distanceM: [Double?] = []
    private var lat: [Double?] = []
    private var lon: [Double?] = []
    private var openStep: OpenStep?

    private struct OpenStep: Sendable {
        let index: Int
        let startedAtSec: Int
        let startDistanceM: Double
        var lastDistanceM: Double
        var powerSum: Double = 0
        var powerCount = 0
        var heartRateSum: Double = 0
        var heartRateCount = 0

        mutating func add(_ sample: WatchRunSample) {
            if let power = sample.powerW, power.isFinite {
                powerSum += power
                powerCount += 1
            }
            if let heartRate = sample.heartRateBpm, heartRate.isFinite {
                heartRateSum += heartRate
                heartRateCount += 1
            }
            lastDistanceM = sample.distanceM
        }
    }

    /// Creates a recorder for `steps`. Pass no steps for an unstructured run.
    public init(identity: WatchRunIdentity, steps: [PreparedStep]) {
        self.identity = identity
        self.steps = steps
        self.state = StepStateMachine.initialState(for: steps)
    }

    /// The number of rows in the recording.
    public var sampleCount: Int { elapsedSec.count }

    /// The active step, or `nil` before the first sample, after the last step, and in an unstructured run.
    public var activeStep: PreparedStep? {
        guard let index = state.activeStepIndex, steps.indices.contains(index) else { return nil }
        return steps[index]
    }

    /// The numbers of the active step up to the last sample, or `nil` in a run without steps and after the last step.
    public var openStepSummary: WatchStepSummary? {
        guard let step = activeStep, let openStep, let last = elapsedSec.last else { return nil }
        return summary(of: openStep, step: step, endedAtSec: last, endDistanceM: openStep.lastDistanceM)
    }

    /// The open lap of a run without steps, or `nil` before the first press and in a run with steps.
    public var openLap: WatchOpenLap? {
        guard steps.isEmpty, !completedSteps.isEmpty, let openStep else { return nil }
        return WatchOpenLap(
            number: openStep.index + 1, startedAtSec: openStep.startedAtSec, startDistanceM: openStep.startDistanceM
        )
    }

    /// The pace behind the label `LAP PACE` in seconds per kilometer, or `nil` in the first
    /// ``DistanceSplitter/minimumLapMeters`` of the lap. The Paper board is A3-01.
    ///
    /// A lap is the active step of a workout. In an open run it starts at the last press of the lap button, or else at
    /// the last whole kilometer or mile of `splitter`. A long step also starts a new lap at each kilometer or mile, see
    /// ``PreparedStep/hasAutomaticLaps``.
    public func lapPaceSecPerKm(elapsedSec: Double, distanceM: Double, splitter: DistanceSplitter) -> Double? {
        if let openLap { return openLap.paceSecPerKm(elapsedSec: elapsedSec, distanceM: distanceM) }
        guard let step = activeStep, let openStep else { return splitter.lapPaceSecPerKm }
        if step.hasAutomaticLaps, splitter.openSplitStartM > openStep.startDistanceM { return splitter.lapPaceSecPerKm }
        let lap = WatchOpenLap(number: openStep.index + 1, startedAtSec: openStep.startedAtSec, startDistanceM: openStep.startDistanceM)
        return lap.paceSecPerKm(elapsedSec: elapsedSec, distanceM: distanceM)
    }

    /// Adds one sample and returns the step events that it caused.
    @discardableResult
    public mutating func record(_ sample: WatchRunSample) -> [StepEvent] {
        guard !isFinished, sample.elapsedSec.isFinite, sample.distanceM.isFinite, sample.elapsedSec >= 0 else {
            return []
        }
        let second = Int(sample.elapsedSec.rounded(.down))
        if let last = elapsedSec.last, second <= last { return [] }
        guard elapsedSec.count < RecordingCodec.maxSampleCount else { return [] }

        let events = steps.isEmpty ? lapEvents(for: sample, second: second) : stepEvents(for: sample)
        for event in events {
            switch event {
            case let .stepCompleted(stepIndex, _, _):
                closeStep(index: stepIndex, endedAtSec: second, endDistanceM: sample.distanceM)
            case let .stepStarted(stepIndex, _, _):
                openStep(index: stepIndex, at: second, sample: sample)
            case .workoutCompleted:
                break
            }
        }
        openStep?.add(sample)
        lastPowerW = sample.powerW.flatMap { $0.isFinite ? $0 : nil }
        if let lastPowerW {
            averagePowerW = ((averagePowerW ?? 0) * powerSampleCount + lastPowerW) / (powerSampleCount + 1)
            powerSampleCount += 1
        }

        elapsedSec.append(second)
        powerW.append(Self.finite(sample.powerW))
        heartRateBpm.append(Self.finite(sample.heartRateBpm))
        speedMps.append(Self.finite(sample.speedMps))
        cadenceSpm.append(Self.finite(sample.cadenceSpm))
        altitudeM.append(Self.finite(sample.altitudeM))
        distanceM.append(sample.distanceM)
        lat.append(Self.finite(sample.lat))
        lon.append(Self.finite(sample.lon))
        return events
    }

    /// Moves the step machine by one sample.
    private mutating func stepEvents(for sample: WatchRunSample) -> [StepEvent] {
        let endsStep = sample.endsAnyStep == true || activeStep?.end == .button
        if sample.buttonPressed, sample.endsAnyStep == nil {
            // An older build ended a button step at each press, also directly after an automatic end.
            state.autoEndElapsedSec = nil
        }
        let result = StepStateMachine.advance(
            state: state,
            steps: steps,
            sample: StepSample(
                elapsedSec: sample.elapsedSec,
                distanceM: sample.distanceM,
                powerW: sample.powerW,
                buttonPressed: sample.buttonPressed && endsStep
            )
        )
        state = result.state
        return result.events
    }

    /// Returns the end and the start of a lap when the runner pressed the button in a run without steps.
    ///
    /// The first lap opens with the first sample. That start gives no event, because a run without a press has no laps.
    private mutating func lapEvents(for sample: WatchRunSample, second: Int) -> [StepEvent] {
        guard let openStep else {
            openStep(index: 0, at: second, sample: sample)
            return []
        }
        guard sample.buttonPressed else { return [] }
        let index = openStep.index
        return [
            .stepCompleted(stepIndex: index, stepName: Self.lap(index).name, elapsedSec: sample.elapsedSec),
            .stepStarted(stepIndex: index + 1, stepName: Self.lap(index + 1).name, elapsedSec: sample.elapsedSec),
        ]
    }

    private mutating func openStep(index: Int, at second: Int, sample: WatchRunSample) {
        openStep = OpenStep(
            index: index, startedAtSec: second, startDistanceM: sample.distanceM, lastDistanceM: sample.distanceM
        )
    }

    /// The step that stands for the lap at `index` in a run without steps.
    private static func lap(_ index: Int) -> PreparedStep {
        PreparedStep(name: "Lap \(index + 1)", kind: .work, end: .button, target: .none)
    }

    /// Closes the open step at the end of the last sample and returns the encoded recording.
    ///
    /// The recorder ignores samples after this call. A second call returns the same recording.
    public mutating func finish() throws -> FinishedWatchRun {
        if !isFinished, let open = openStep, !steps.isEmpty || !completedSteps.isEmpty {
            let end = (elapsedSec.last ?? open.startedAtSec) + 1
            closeStep(index: open.index, endedAtSec: end, endDistanceM: open.lastDistanceM)
        }
        isFinished = true
        let header = RecordingHeader(
            runId: identity.runId,
            preparedRunId: identity.preparedRunId,
            family: identity.family,
            powerSource: identity.powerSource,
            device: identity.device,
            startedAt: identity.startedAt,
            timeZone: identity.timeZone,
            columns: Self.columnNames,
            stepEvents: stepEvents
        )
        let samples = RecordingSampleColumns(
            elapsedSec: elapsedSec,
            powerW: powerW,
            heartRateBpm: heartRateBpm,
            speedMps: speedMps,
            cadenceSpm: cadenceSpm,
            altitudeM: altitudeM,
            distanceM: distanceM,
            lat: lat,
            lon: lon
        )
        let recording = WatchRecording(header: header, samples: samples)
        let data = try RecordingCodec.encode(recording)
        return FinishedWatchRun(recording: recording, data: data, sha256: SHA256.hex(data), steps: completedSteps)
    }

    private mutating func closeStep(index: Int, endedAtSec: Int, endDistanceM: Double) {
        guard let open = openStep, open.index == index, steps.isEmpty || steps.indices.contains(index) else { return }
        openStep = nil
        let step = steps.isEmpty ? Self.lap(index) : steps[index]
        let summary = summary(of: open, step: step, endedAtSec: endedAtSec, endDistanceM: endDistanceM)
        completedSteps.append(summary)
        stepEvents.append(Self.event(for: summary, end: step.end, isLap: steps.isEmpty))
    }

    private func summary(of open: OpenStep, step: PreparedStep, endedAtSec: Int, endDistanceM: Double) -> WatchStepSummary {
        WatchStepSummary(
            stepIndex: open.index,
            name: step.name,
            kind: step.kind,
            startedAtSec: open.startedAtSec,
            endedAtSec: max(endedAtSec, open.startedAtSec),
            target: step.target,
            actualAvgPowerW: open.powerCount > 0 ? open.powerSum / Double(open.powerCount) : nil,
            actualAvgHrBpm: open.heartRateCount > 0 ? open.heartRateSum / Double(open.heartRateCount) : nil,
            actualDistanceM: max(0, endDistanceM - open.startDistanceM)
        )
    }

    private static func event(for summary: WatchStepSummary, end: PreparedStepEnd, isLap: Bool) -> RecordingStepEvent {
        var plannedDurationSec: Double?
        var plannedDistanceM: Double?
        switch end {
        case let .time(seconds):
            plannedDurationSec = seconds
        case let .distance(meters):
            plannedDistanceM = meters
        case .button:
            break
        }
        return RecordingStepEvent(
            stepIndex: summary.stepIndex,
            name: summary.name,
            kind: recordingKind(summary.kind),
            isLap: isLap ? true : nil,
            startedAtSec: summary.startedAtSec,
            endedAtSec: summary.endedAtSec,
            target: recordingTarget(summary.target),
            plannedDurationSec: plannedDurationSec,
            plannedDistanceM: plannedDistanceM
        )
    }

    private static func recordingKind(_ kind: PreparedStepKind) -> RecordingStepKind {
        switch kind {
        case .warmUp: return .warmUp
        case .work: return .work
        case .recovery: return .recovery
        case .coolDown: return .coolDown
        }
    }

    private static func recordingTarget(_ target: PreparedStepTarget) -> RecordingStepTarget {
        switch target {
        case let .power(minWatts, maxWatts):
            return .power(minWatts: minWatts, maxWatts: maxWatts)
        case let .pace(minSecondsPerKilometer, maxSecondsPerKilometer):
            return .pace(minSecondsPerKilometer: minSecondsPerKilometer, maxSecondsPerKilometer: maxSecondsPerKilometer)
        case let .heartRate(minBeatsPerMinute, maxBeatsPerMinute):
            return .heartRate(minBeatsPerMinute: minBeatsPerMinute, maxBeatsPerMinute: maxBeatsPerMinute)
        case .none:
            return .none
        }
    }

    private static func finite(_ value: Double?) -> Double? {
        guard let value, value.isFinite else { return nil }
        return value
    }
}
