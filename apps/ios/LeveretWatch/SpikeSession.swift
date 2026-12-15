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
            let configuration = HKWorkoutConfiguration()
            configuration.activityType = .running
            configuration.locationType = .outdoor
            let session = try HKWorkoutSession(healthStore: healthStore, configuration: configuration)
            let builder = session.associatedWorkoutBuilder()
            builder.dataSource = HKLiveWorkoutDataSource(healthStore: healthStore, workoutConfiguration: configuration)
            let bridge = WorkoutSessionBridge { [weak self] update in
                Task { @MainActor in self?.receive(update) }
            }
            session.delegate = bridge
            builder.delegate = bridge

            let start = Date()
            guard let file = SpikeLogFile(start: start) else {
                phase = .failed("The log file could not be created.")
                return
            }
            session.startActivity(with: start)
            try await builder.beginCollection(at: start)

            self.session = session
            self.builder = builder
            self.bridge = bridge
            self.file = file
            startDate = start
            tracker = PowerGapTracker(limit: 3)
            podPower = nil
            maximumGap = 0
            currentGap = 0
            gapCount = 0
            phase = .running
            startClock()
        } catch {
            phase = .failed(error.localizedDescription)
        }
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
            file?.append("error,\(elapsed),\(error.localizedDescription.filter { $0 != "," })")
        }
        builder.discardWorkout()
        let name = file?.name ?? ""
        file?.close()
        file = nil
        self.session = nil
        self.builder = nil
        bridge = nil
        phase = .ended(file: name)
    }

    private var isEnded: Bool {
        if case .ended = phase { return true }
        if case .failed = phase { return true }
        return false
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
        if let gap = tracker.record(at: secondsSinceStart(sample.timestamp)) {
            gapCount += 1
            file?.append(SpikeLogRow.gapLine(gap))
        }
        maximumGap = tracker.maximumGap
    }

    private func receive(_ update: WorkoutUpdate) {
        switch update {
        case let .heartRate(value):
            heartRate = value
        case let .watchPower(value):
            watchPower = value
        case .sessionState:
            break
        case let .failure(message):
            file?.append("error,\(elapsed),\(message.filter { $0 != "," })")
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
        file?.append(row.csvLine)
    }
}
