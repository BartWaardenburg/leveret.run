import Foundation
import HealthKit
import LeveretCore
import LeveretDevice
import Observation
import WatchKit

/// The pod spike of ADR 0005: a running workout session with the pod connected, and a log of one row per second.
///
/// The workout session keeps the application running with the display off.
/// The session discards the workout at the end, so Apple Health gets no copy of the test run.
@MainActor
@Observable
final class SpikeSession {
    /// The phase of the spike.
    enum Phase: Equatable {
        case ready
        case starting
        case running
        case ending
        case ended(file: String)
        case failed(String)
    }

    private(set) var phase: Phase = .ready
    private(set) var podState: PodState = .searching
    private(set) var podPower: Double?
    private(set) var elapsed: Double = 0
    private(set) var maximumGap: Double = 0
    private(set) var currentGap: Double = 0
    private(set) var gapCount = 0
    /// The first error of the log file in this session. The file has no rows after this error.
    private(set) var recordingError: SpikeLogError?

    private let pod = PodPowerSource()
    private let healthStore = HKHealthStore()
    private var session: HKWorkoutSession?
    private var builder: HKLiveWorkoutBuilder?
    private var bridge: WorkoutSessionBridge?
    private var file: SpikeLogFile?
    private var tracker = PowerGapTracker(limit: 3)
    private var startDate: Date?
    private var tasks: [Task<Void, Never>] = []
    private var clockTask: Task<Void, Never>?

    private var podCadence: Double?
    private var podSpeed: Double?
    private var heartRate: Double?
    private var watchPower: Double?

    init() {
        tasks.append(Task { [weak self, pod] in
            for await state in pod.states() {
                self?.podState = state
            }
        })
        tasks.append(Task { [weak self, pod] in
            for await sample in pod.samples() {
                self?.receivePower(sample)
            }
        })
        tasks.append(Task { [weak self, pod] in
            for await sample in pod.strideSamples() {
                self?.podCadence = Double(sample.cadence)
                self?.podSpeed = sample.metersPerSecond
            }
        })
    }

    /// Connects to the pod before the start, so the runner sees its state.
    func prepare() {
        pod.start()
        WKInterfaceDevice.current().isBatteryMonitoringEnabled = true
    }

    /// Starts the workout session, the log file and the clock of one row per second.
    func start() async {
        guard phase == .ready || isEnded else { return }
        phase = .starting
        do {
            try await healthStore.requestAuthorization(
                toShare: [HKObjectType.workoutType()],
                read: [HKQuantityType(.heartRate), HKQuantityType(.runningPower)]
            )
        } catch {
            phase = .failed(error.localizedDescription)
            return
        }
        guard phase == .starting else { return }

        let configuration = HKWorkoutConfiguration()
        configuration.activityType = .running
        configuration.locationType = .outdoor
        let session: HKWorkoutSession
        do {
            session = try HKWorkoutSession(healthStore: healthStore, configuration: configuration)
        } catch {
            phase = .failed(error.localizedDescription)
            return
        }
        let start = Date()
        let file: SpikeLogFile
        do {
            file = try SpikeLogFile(start: start)
        } catch {
            phase = .failed("Log file not created: \(error.message)")
            return
        }

        let builder = session.associatedWorkoutBuilder()
        builder.dataSource = HKLiveWorkoutDataSource(healthStore: healthStore, workoutConfiguration: configuration)
        let bridge = WorkoutSessionBridge { [weak self] update in
            Task { @MainActor in self?.receive(update) }
        }
        session.delegate = bridge
        builder.delegate = bridge
        self.session = session
        self.builder = builder
        self.bridge = bridge
        self.file = file
        startDate = start
        tracker = PowerGapTracker(limit: 3)
        recordingError = nil
        podPower = nil
        elapsed = 0
        maximumGap = 0
        currentGap = 0
        gapCount = 0

        session.startActivity(with: start)
        do {
            try await builder.beginCollection(at: start)
        } catch {
            fail("Workout not started: \(error.localizedDescription)")
            return
        }
        guard phase == .starting else { return }
        phase = .running
        startClock()
    }

    /// Ends the session, closes the log file and discards the workout.
    func end() async {
        guard phase == .running, let session, let builder else { return }
        phase = .ending
        tick()
        clockTask?.cancel()
        clockTask = nil
        session.end()
        do {
            try await builder.endCollection(at: Date())
        } catch {
            write("error,\(Self.cell(elapsed)),\(Self.cell(error.localizedDescription))", at: elapsed)
        }
        let name = file?.name ?? ""
        tearDown(at: elapsed)
        if let recordingError {
            phase = .failed("Log incomplete: \(recordingError.message)")
        } else {
            phase = .ended(file: name)
        }
    }

    private var isEnded: Bool {
        if case .ended = phase { return true }
        if case .failed = phase { return true }
        return false
    }

    /// Stops the recording after a failure of the workout session, and shows `message`.
    private func fail(_ message: String) {
        guard phase == .starting || phase == .running else { return }
        let time = secondsSinceStart(Date())
        write("error,\(Self.cell(time)),\(Self.cell(message))", at: time)
        session?.end()
        tearDown(at: time)
        if let recordingError {
            phase = .failed("\(message) Log incomplete: \(recordingError.message)")
        } else {
            phase = .failed(message)
        }
    }

    /// Stops the clock, closes the open power gap and the log file, and discards the workout.
    private func tearDown(at time: Double) {
        clockTask?.cancel()
        clockTask = nil
        if let gap = tracker.finish(at: time) {
            gapCount += 1
            write(SpikeLogRow.gapLine(gap), at: time)
        }
        maximumGap = tracker.maximumGap
        currentGap = 0
        do {
            try file?.close()
        } catch {
            recordingError = recordingError ?? error
        }
        builder?.discardWorkout()
        file = nil
        session = nil
        builder = nil
        bridge = nil
    }

    /// Appends one line to the log file, and keeps the first file error in ``recordingError``.
    private func write(_ line: String, at time: Double) {
        guard let file else { return }
        do {
            try file.append(line, at: time)
        } catch {
            recordingError = recordingError ?? error
        }
    }

    private static func cell(_ value: Double) -> String {
        String(format: "%.1f", locale: Locale(identifier: "en_US_POSIX"), value)
    }

    private static func cell(_ text: String) -> String {
        text.filter { $0 != "," && !$0.isNewline }
    }

    private func startClock() {
        clockTask?.cancel()
        clockTask = Task { [weak self] in
            let clock = ContinuousClock()
            var next = clock.now
            while !Task.isCancelled {
                next = next.advanced(by: .seconds(1))
                try? await Task.sleep(until: next, clock: clock)
                self?.tick()
            }
        }
    }

    private func secondsSinceStart(_ date: Date) -> Double {
        guard let startDate else { return 0 }
        return date.timeIntervalSince(startDate)
    }

    private func receivePower(_ sample: PowerSample) {
        podPower = sample.watts
        guard phase == .running else { return }
        let time = secondsSinceStart(sample.timestamp)
        if let gap = tracker.record(at: time) {
            gapCount += 1
            write(SpikeLogRow.gapLine(gap), at: time)
        }
        maximumGap = tracker.maximumGap
    }

    private func receive(_ update: WorkoutUpdate) {
        switch update {
        case let .heartRate(value):
            heartRate = value
        case let .watchPower(value):
            watchPower = value
        case .distance, .speed:
            break
        case let .sessionState(state):
            switch state {
            case .ended, .stopped:
                fail("The workout session stopped.")
            default:
                break
            }
        case let .failure(message):
            fail("Workout failed: \(message)")
        }
    }

    private func tick() {
        guard phase == .running || phase == .ending else { return }
        elapsed = secondsSinceStart(Date())
        currentGap = tracker.currentGap(at: elapsed)
        maximumGap = tracker.maximumGap
        let battery = WKInterfaceDevice.current().batteryLevel
        let row = SpikeLogRow(
            elapsed: elapsed,
            podPower: podPower,
            podCadence: podCadence,
            podSpeed: podSpeed,
            heartRate: heartRate,
            watchPower: watchPower,
            powerAge: tracker.lastReading > 0 ? currentGap : nil,
            podState: podState.logName,
            battery: battery >= 0 ? Double(battery) * 100 : nil
        )
        write(row.csvLine, at: elapsed)
    }
}
