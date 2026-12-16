import Foundation
import HealthKit
import LeveretCore
import LeveretDevice
import Observation
import WatchKit

/// Plays the haptic patterns on the Taptic Engine of the watch. Each pattern is one short tap.
struct WatchHapticPlayer: HapticPlayer {
    func play(_ pattern: HapticPattern) {
        let type: WKHapticType
        switch pattern {
        case .stepChange: type = .directionUp
        case .workoutEnd: type = .success
        case .failure: type = .failure
        }
        Task { @MainActor in WKInterfaceDevice.current().play(type) }
    }
}

/// One run on the watch: the workout session, the pod, the clock of one sample per second and the recorder.
///
/// The session saves the workout to Apple Health at the end. The recording goes to the upload queue,
/// so the run needs no network. When the workout session fails, the session keeps the samples up to
/// that moment and ends the run.
@MainActor
@Observable
final class RunSession {
    /// The phase of the run.
    enum Phase: Equatable {
        case starting
        case running
        case ending
        /// The run ended. `queued` is `false` when the upload queue refused the recording.
        case ended(queued: Bool, healthSaved: Bool)
        case failed(String)
    }

    let plan: RunPlan
    private(set) var phase: Phase = .starting
    private(set) var recorder: WatchRunRecorder
    private(set) var elapsed: Double = 0
    private(set) var heartRate: Double?
    private(set) var podState: PodState = .searching
    /// The step that started on the last step change, while the full-screen signal shows.
    private(set) var stepSignal: RunCue?

    private let model: WatchModel
    private let haptics: any HapticPlayer
    private let pod = PodPowerSource()
    private let healthStore = HKHealthStore()
    private var session: HKWorkoutSession?
    private var builder: HKLiveWorkoutBuilder?
    private var bridge: WorkoutSessionBridge?
    private var startDate: Date?
    private var tasks: [Task<Void, Never>] = []
    private var clockTask: Task<Void, Never>?
    private var signalTask: Task<Void, Never>?
    private var buttonPressed = false

    private var podPower: PowerSample?
    private var podSpeed: Double?
    private var podCadence: Double?
    private var watchPower: Double?
    private var watchSpeed: Double?
    private var distance: Double = 0

    init(plan: RunPlan, model: WatchModel, haptics: any HapticPlayer = WatchHapticPlayer()) {
        self.plan = plan
        self.model = model
        self.haptics = haptics
        recorder = WatchRunRecorder(
            identity: WatchRunIdentity(
                runId: UUID().uuidString.lowercased(),
                preparedRunId: plan.preparedRunId,
                family: plan.family,
                powerSource: .watch,
                device: WKInterfaceDevice.current().model,
                startedAt: 0
            ),
            steps: plan.steps
        )
        tasks.append(Task { [weak self, pod] in
            for await state in pod.states() {
                self?.podState = state
            }
        })
        tasks.append(Task { [weak self, pod] in
            for await sample in pod.samples() {
                self?.podPower = sample
            }
        })
        tasks.append(Task { [weak self, pod] in
            for await sample in pod.strideSamples() {
                self?.podSpeed = sample.metersPerSecond
                self?.podCadence = Double(sample.cadence)
            }
        })
        pod.start()
    }

    /// The power that the screen shows: the source of the recording, or `nil` without a recent reading.
    var power: Double? { recorder.lastPowerW }

    /// The active step, or `nil` in a run without steps and after the last step.
    var activeStep: PreparedStep? { recorder.activeStep }

    /// Starts the workout session and the clock.
    func start() async {
        guard phase == .starting else { return }
        do {
            try await healthStore.requestAuthorization(
                toShare: [HKObjectType.workoutType(), HKQuantityType(.distanceWalkingRunning)],
                read: [
                    HKQuantityType(.heartRate),
                    HKQuantityType(.runningPower),
                    HKQuantityType(.runningSpeed),
                    HKQuantityType(.distanceWalkingRunning),
                ]
            )
        } catch {
            phase = .failed(error.localizedDescription)
            return
        }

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

        let start = Date()
        startDate = start
        let powerSource: RecordingPowerSource
        if case .connected = podState {
            powerSource = .pod
        } else {
            powerSource = .watch
        }
        let old = recorder.identity
        recorder = WatchRunRecorder(
            identity: WatchRunIdentity(
                runId: old.runId,
                preparedRunId: old.preparedRunId,
                family: old.family,
                powerSource: powerSource,
                device: old.device,
                startedAt: Int64((start.timeIntervalSince1970 * 1000).rounded())
            ),
            steps: plan.steps
        )

        session.startActivity(with: start)
        do {
            try await builder.beginCollection(at: start)
        } catch {
            session.end()
            phase = .failed(error.localizedDescription)
            return
        }
        phase = .running
        tick()
        startClock()
    }

    /// Ends the active step on the next sample, when the step ends with the button.
    func lap() {
        guard phase == .running else { return }
        buttonPressed = true
    }

    /// Ends the run, saves the workout to Apple Health and puts the recording in the upload queue.
    func end() async {
        guard phase == .running, let session, let builder else { return }
        phase = .ending
        clockTask?.cancel()
        clockTask = nil
        tick()
        session.end()
        var healthSaved = false
        do {
            try await builder.endCollection(at: Date())
            healthSaved = try await builder.finishWorkout() != nil
        } catch {
            healthSaved = false
        }
        await finishRecording(healthSaved: healthSaved)
    }

    private func finishRecording(healthSaved: Bool) async {
        pod.stop()
        tasks.forEach { $0.cancel() }
        tasks = []
        signalTask?.cancel()
        stepSignal = nil
        let queued: Bool
        do {
            queued = await model.enqueue(try recorder.finish())
        } catch {
            queued = false
        }
        haptics.play(queued ? .workoutEnd : .failure)
        phase = .ended(queued: queued, healthSaved: healthSaved)
        session = nil
        builder = nil
        bridge = nil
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

    /// Records one sample. The pod gives power, speed and cadence when it read them in the last 3 seconds.
    private func tick() {
        guard phase == .running || phase == .ending, let startDate else { return }
        let now = Date()
        elapsed = now.timeIntervalSince(startDate)
        let podIsFresh = podPower.map { now.timeIntervalSince($0.timestamp) <= 3 } ?? false
        let power: Double?
        switch recorder.identity.powerSource {
        case .pod: power = podIsFresh ? podPower?.watts : nil
        case .watch: power = watchPower
        }
        let events = recorder.record(
            WatchRunSample(
                elapsedSec: elapsed,
                distanceM: distance,
                powerW: power,
                heartRateBpm: heartRate,
                speedMps: podIsFresh ? (podSpeed ?? watchSpeed) : watchSpeed,
                cadenceSpm: podIsFresh ? podCadence : nil,
                buttonPressed: buttonPressed
            )
        )
        buttonPressed = false
        guard let cue = RunCue.cue(for: events) else { return }
        switch cue {
        case .stepStarted:
            haptics.play(.stepChange)
            showSignal(cue)
        case .workoutCompleted:
            haptics.play(.workoutEnd)
        }
    }

    /// Shows the full-screen step signal for 3 seconds.
    private func showSignal(_ cue: RunCue) {
        stepSignal = cue
        signalTask?.cancel()
        signalTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(3))
            guard !Task.isCancelled else { return }
            self?.stepSignal = nil
        }
    }

    private func receive(_ update: WorkoutUpdate) {
        switch update {
        case let .heartRate(value):
            heartRate = value
        case let .watchPower(value):
            watchPower = value
        case let .distance(value):
            distance = max(distance, value)
        case let .speed(value):
            watchSpeed = value
        case let .sessionState(state):
            switch state {
            case .ended, .stopped:
                if phase == .running { fail("The workout session stopped.") }
            default:
                break
            }
        case let .failure(message):
            fail(message)
        }
    }

    /// Keeps the samples up to now, ends the session and queues the recording.
    private func fail(_ message: String) {
        guard phase == .running else { return }
        clockTask?.cancel()
        clockTask = nil
        tick()
        phase = .ending
        session?.end()
        builder?.discardWorkout()
        Task {
            await finishRecording(healthSaved: false)
            phase = .failed(message)
        }
    }
}
