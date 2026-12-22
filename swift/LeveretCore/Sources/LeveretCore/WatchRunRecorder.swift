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
/// falls on a second that it already has. An unstructured run has no steps and no step events.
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

    /// Adds one sample and returns the step events that it caused.
    @discardableResult
    public mutating func record(_ sample: WatchRunSample) -> [StepEvent] {
        guard !isFinished, sample.elapsedSec.isFinite, sample.distanceM.isFinite, sample.elapsedSec >= 0 else {
            return []
        }
        let second = Int(sample.elapsedSec.rounded(.down))
        if let last = elapsedSec.last, second <= last { return [] }
        guard elapsedSec.count < RecordingCodec.maxSampleCount else { return [] }

        let result = StepStateMachine.advance(
            state: state,
            steps: steps,
            sample: StepSample(
                elapsedSec: sample.elapsedSec,
                distanceM: sample.distanceM,
                powerW: sample.powerW,
                buttonPressed: sample.buttonPressed
            )
        )
        state = result.state
        for event in result.events {
            switch event {
            case let .stepCompleted(stepIndex, _, _):
                closeStep(index: stepIndex, endedAtSec: second, endDistanceM: sample.distanceM)
            case let .stepStarted(stepIndex, _, _):
                openStep = OpenStep(
                    index: stepIndex,
                    startedAtSec: second,
                    startDistanceM: sample.distanceM,
                    lastDistanceM: sample.distanceM
                )
            case .workoutCompleted:
                break
            }
        }
        openStep?.add(sample)
        lastPowerW = sample.powerW.flatMap { $0.isFinite ? $0 : nil }

        elapsedSec.append(second)
        powerW.append(Self.finite(sample.powerW))
        heartRateBpm.append(Self.finite(sample.heartRateBpm))
        speedMps.append(Self.finite(sample.speedMps))
        cadenceSpm.append(Self.finite(sample.cadenceSpm))
        altitudeM.append(Self.finite(sample.altitudeM))
        distanceM.append(sample.distanceM)
        lat.append(Self.finite(sample.lat))
        lon.append(Self.finite(sample.lon))
        return result.events
    }

    /// Closes the open step at the end of the last sample and returns the encoded recording.
    ///
    /// The recorder ignores samples after this call. A second call returns the same recording.
    public mutating func finish() throws -> FinishedWatchRun {
        if !isFinished, let open = openStep {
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
        guard let open = openStep, open.index == index, steps.indices.contains(index) else { return }
        openStep = nil
        let step = steps[index]
        let summary = WatchStepSummary(
            stepIndex: index,
            name: step.name,
            kind: step.kind,
            startedAtSec: open.startedAtSec,
            endedAtSec: max(endedAtSec, open.startedAtSec),
            target: step.target,
            actualAvgPowerW: open.powerCount > 0 ? open.powerSum / Double(open.powerCount) : nil,
            actualAvgHrBpm: open.heartRateCount > 0 ? open.heartRateSum / Double(open.heartRateCount) : nil,
            actualDistanceM: max(0, endDistanceM - open.startDistanceM)
        )
        completedSteps.append(summary)
        stepEvents.append(Self.event(for: summary, end: step.end))
    }

    private static func event(for summary: WatchStepSummary, end: PreparedStepEnd) -> RecordingStepEvent {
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
