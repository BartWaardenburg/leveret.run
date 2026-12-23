import CoreLocation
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
        case .stepChange: type = .start
        case .pause: type = .stop
        case .workoutEnd: type = .success
        case .failure: type = .failure
        case .overTarget: type = .directionUp
        case .underTarget: type = .directionDown
        }
        Task { @MainActor in WKInterfaceDevice.current().play(type) }
    }
}

/// One run on the watch: the workout session, the pod, the GPS, the clock of one sample per second and the recorder.
///
/// A new run starts armed in ``Phase/ready``: the pod and the GPS search, and the workout session
/// is prepared, so the start has no delay. The session writes each sample to a ``RunJournal``, so a
/// crash loses no sample. At the next launch the runner resumes the run or saves it as is. At the
/// end, the session puts the recording in the upload queue on disk first, then saves the workout to
/// Apple Health, and starts the upload without waiting for it. The run needs no network.
///
/// The elapsed time is moving time: a pause stops it. The distance comes from one source for the full
/// run (``DistanceSourceLock``). With the pod source, a second without a fresh pod speed uses the
/// distance of the watch for that second. The power comes from one source for the full run too
/// (``PowerSourcePreference``). When the locked pod sends no power for more than 3 seconds, the live
/// screen shows the gap and no power, without a haptic or a sound (ADR 0005). The calibration
/// factor scales the pod speed and distance, never the power.
@MainActor
@Observable
final class RunSession {
    /// The reason of a pause, for the badge on the paused screen.
    enum PauseReason: Equatable {
        case manual
        case auto
    }

    /// The phase of the run.
    enum Phase: Equatable {
        /// The run is armed: the sensors search and the runner can start.
        case ready
        case starting
        case running
        case paused(PauseReason)
        case ending
        /// The run ended. See ``savedRecording`` for its recording.
        case ended(healthSaved: Bool)
        /// The runner cancelled or discarded the run. The watch keeps no recording.
        case closed
        case failed(String)
    }

    /// `true` when no sample comes any more.
    var isOver: Bool {
        switch phase {
        case .ended, .closed, .failed: return true
        case .ready, .starting, .running, .paused, .ending: return false
        }
    }

    /// The result of a press at a course marker in race mode, shown for 2 seconds.
    enum MarkerFlash: Equatable {
        /// The course distance snapped to a marker.
        case snapped(MarkerSnap)
        /// No marker was near enough.
        case noMarker
    }

    /// The numbers of a snap to a course marker, at the moment of the press.
    struct MarkerSnap: Equatable {
        /// The kilometers or miles of the marker.
        let marker: Int
        /// The split that the marker closed.
        let split: DistanceSplit?
        /// The finish time from the distance and the time of the marker.
        let projection: RaceProjection
        /// The distance that the watch or the pod measured, in meters.
        let measuredM: Double
        /// The distance of the marker in meters.
        let markerM: Double
    }

    /// The change from one step of a workout to the next, for the full-screen signal.
    struct StepChange: Equatable {
        /// The numbers of the step that ended.
        let ended: WatchStepSummary
        /// The place of the new step in the plan.
        let nextIndex: Int
    }

    /// The seconds that the card of a lap or of the last step stays on the live screen.
    static let completedCardSeconds = 4.0
    /// The seconds that the step signal fills the screen.
    static let stepSignalSeconds = 3.0

    /// The seconds that a target alert shows in the title of the pages without the zone of the live value.
    static let targetAlertSeconds = 4.0

    /// The plan of the run. The start removes the power targets that are on the scale of the other power source.
    private(set) var plan: RunPlan
    /// The title of each step of the plan. See ``RunPlan/stepTitles``.
    private(set) var stepTitles: [String]
    /// The pages that the Digital Crown shows during the run.
    private(set) var pages: [LivePage]
    /// The reps that the runner finished. It changes only at the end of a rep, so a table does not draw each second.
    private(set) var reps: RepTable
    /// The closed kilometers or miles. It changes only at the end of a split and at a marker.
    private(set) var splits: [DistanceSplit] = []
    /// The side of the target that the last alert was about, while the title of a page shows it.
    private(set) var targetAlert: TargetZoneStatus?
    let settings: WatchRunSettings
    /// The race goal in race mode, otherwise `nil`. It is fixed from the start of the run.
    private(set) var race: RaceGoal?
    /// The units of the screens. They are fixed from the start of the run.
    private(set) var display: WatchDisplay
    let location = LocationTracker()

    private(set) var phase: Phase
    private(set) var recorder: WatchRunRecorder
    /// The moving seconds of the run.
    private(set) var elapsed: Double = 0
    /// The heart rate on the live screen, or `nil` without a fresh reading.
    private(set) var liveHeartRate: Double?
    private(set) var podState: PodState = .searching
    /// The measured distance in meters.
    private(set) var distance: Double = 0
    /// The power on the live screen: the rolling average over the smoothing window of the settings.
    private(set) var livePower: Double?
    /// The lap or the last step that ended, while its card shows on the live screen.
    private(set) var completedCard: WatchStepSummary?
    /// The step change that fills the screen, or `nil`.
    private(set) var stepSignal: StepChange?
    /// `true` when a crash would lose samples of this run, because the disk refuses the journal.
    private(set) var isUnprotected = false
    private(set) var markerFlash: MarkerFlash?
    /// The offset in meters between the course distance and the measured distance, set by a marker snap.
    private(set) var courseOffsetM: Double = 0
    private(set) var splitter: DistanceSplitter
    /// `true` when the heart rate sensor is ready: the workout session is prepared or running.
    private(set) var heartRateReady = false
    /// The speed of the last second in meters per second, or `nil` without a fresh reading.
    private(set) var speed: Double?
    /// The average pace over the last 10 seconds in seconds per kilometer, or `nil` without a fresh reading.
    private(set) var livePace: Double?
    /// The average power of the samples with a power reading, or `nil` without a reading.
    var averagePower: Double? { recorder.averagePowerW }
    /// The seconds since the last power reading of the locked pod, while that gap is longer than 3 seconds.
    /// `nil` while the pod sends power, and in a run with watch power.
    private(set) var podGapSeconds: Double?
    /// The battery of the watch and Low Power Mode, read at the arm and every 30 seconds of the run.
    private(set) var battery = WatchBatteryStatus(level: -1, lowPowerMode: false)
    /// The finished recording after the end, for the summary.
    private(set) var finished: FinishedWatchRun?
    private(set) var totals: RunTotals?
    /// The place on the route, or `nil` for a run without a route or without the file of its route.
    /// The recorder never reads it.
    private(set) var follower: RouteFollower?

    private let model: WatchModel
    private let store: WatchSettingsStore
    /// The queue of the account that was paired when the run started.
    private let queue: UploadQueue?
    private var journal: RunJournalWriter?
    private let haptics: any HapticPlayer
    private let pod = PodPowerSource()
    private let healthStore = HKHealthStore()
    private var session: HKWorkoutSession?
    private var builder: HKLiveWorkoutBuilder?
    private var bridge: WorkoutSessionBridge?
    private var tasks: [Task<Void, Never>] = []
    private var clockTask: Task<Void, Never>?
    private var cardTask: Task<Void, Never>?
    private var signalTask: Task<Void, Never>?
    private var flashTask: Task<Void, Never>?
    private var alertTask: Task<Void, Never>?
    private var isArming = false
    /// `true` from a press of the lap button until a sample with that press is in the recording.
    private var buttonPressed = false
    private var presses = PressGuard()

    /// The wall-clock start of the run on this watch, for the auto-pause.
    private var wallStart: Date?
    /// The moving time of the run. It runs only while the run runs.
    private var clock = MovingClock()
    private var smoothing: RollingAverage
    private var speedSmoothing = RollingAverage(window: .tenSeconds)
    private var autoPause = AutoPauseDetector()
    private var targetAlerts = TargetAlerts()
    /// `true` when the run pauses by itself when the runner stands still.
    let autoPauseEnabled: Bool

    private var distanceSource: DistanceSourceLock = .watch
    /// The distance of the samples before an interruption, in meters.
    private var distanceBase: Double = 0
    private var podDistance: PodDistanceIntegrator
    /// The distance of the watch that the run used, in meters.
    private var watchMeters: Double = 0
    /// The distance of the watch since the last sample, in meters.
    private var pendingWatchMeters: Double = 0
    /// The last cumulative distance of the workout builder, or `nil` before the first value of a recovered session.
    private var lastWatchDistance: Double? = 0

    /// The gaps in the power of the locked pod, on moving time.
    private var powerGaps = PowerGapTracker(limit: 3)
    /// The start of the open power gap that the journal holds, so the journal gets each open gap once.
    private var journaledOpenGap: Double?
    /// The time of the last battery read during the run.
    private var lastBatteryRead: Date?
    private var podPower: PowerSample?
    private var podStride: StrideSample?
    private var sensors = WatchSensors()

    /// The seconds between two looks for a route file that is not on the watch yet.
    private static let routeRetrySeconds = 30.0
    /// The positions of the run while the route is not loaded yet, so a late route file starts at the right place.
    private var routeTrace: [RunPosition] = []

    /// Creates an armed run. The pod starts to search at once.
    init(
        plan: RunPlan, model: WatchModel, store: WatchSettingsStore, haptics: any HapticPlayer = WatchHapticPlayer()
    ) {
        let settings = store.settings
        self.plan = plan
        (stepTitles, pages, reps) = Self.tables(plan, completed: [])
        self.settings = settings
        self.store = store
        race = plan.kind == .race ? store.race.goal : nil
        display = store.display(recording: settings.powerSource.resolveForRun(podConnected: false))
        splitter = DistanceSplitter(unit: store.display.unit)
        self.model = model
        queue = model.queue
        self.haptics = haptics
        phase = .ready
        smoothing = RollingAverage(window: settings.powerSmoothing)
        podDistance = PodDistanceIntegrator(calibration: settings.podCalibration)
        autoPauseEnabled = Self.autoPauses(plan, settings: settings)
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
        listenToPod()
        loadRoute()
    }

    /// Opens the journal of an interrupted run again. Call ``resumeInterrupted()`` next.
    init(
        resuming run: InterruptedRun,
        model: WatchModel,
        store: WatchSettingsStore,
        haptics: any HapticPlayer = WatchHapticPlayer()
    ) throws(RunJournalError) {
        let settings = store.settings
        let resumed = try RunJournal.resume(run, unit: store.display.unit)
        let plan = RunPlan(interrupted: run, hidesNames: model.hidesNames)
        self.plan = plan
        (stepTitles, pages, reps) = Self.tables(plan, completed: resumed.recorder.completedSteps)
        // The journal holds the steps after the check of the start.
        self.settings = settings
        self.store = store
        let race = plan.kind == .race ? store.race.goal : nil
        self.race = race
        display = store.display(recording: resumed.recorder.identity.powerSource)
        splitter = resumed.splitter
        splits = resumed.splitter.splits
        self.model = model
        queue = model.queue
        self.haptics = haptics
        phase = .starting
        smoothing = RollingAverage(window: settings.powerSmoothing)
        podDistance = PodDistanceIntegrator(calibration: settings.podCalibration)
        autoPauseEnabled = Self.autoPauses(plan, settings: settings)
        recorder = resumed.recorder
        journal = RunJournalWriter(resumed.journal)
        clock = MovingClock(base: resumed.movingSeconds)
        elapsed = clock.base
        if let last = resumed.lastSample {
            distanceBase = last.distanceM
            distance = last.distanceM
        }
        courseOffsetM = race == nil ? 0 : resumed.courseOffsetM
        // A journal of an older build has no distance source: the pod distance then needs pod power.
        distanceSource = resumed.distanceSource
            ?? (settings.distanceSource == .pod && resumed.recorder.identity.powerSource == .pod ? .pod : .watch)
        powerGaps = resumed.powerGapTracker(limit: 3)
        journaledOpenGap = resumed.openPowerGapStart
        routeTrace = plan.route == nil ? [] : resumed.positions
        model.runStarted(runId: run.identity.runId)
        listenToPod()
        loadRoute()
    }

    /// The parts of the pages that follow from the plan and the finished steps.
    private static func tables(
        _ plan: RunPlan, completed: [WatchStepSummary]
    ) -> (titles: [String], pages: [LivePage], reps: RepTable) {
        (
            plan.stepTitles, LivePage.pages(isRace: plan.kind == .race, steps: plan.steps),
            RepTable(steps: plan.steps, completed: completed)
        )
    }

    /// Returns `true` when the run pauses by itself when the runner stands still.
    ///
    /// A race never pauses. A structured workout pauses only with ``AutoPauseMode/always``.
    private static func autoPauses(_ plan: RunPlan, settings: WatchRunSettings) -> Bool {
        plan.kind != .race && settings.autoPause.applies(to: plan.family, stepCount: plan.steps.count)
    }

    /// The name of the route on the watch, or `nil` without a route or without its file.
    var routeName: String? { plan.route.flatMap { model.routes[$0]?.name } }

    /// The active step, or `nil` in a run without steps and after the last step.
    var activeStep: PreparedStep? { recorder.activeStep }

    /// The pause reason while the run is paused, otherwise `nil`.
    var pauseReason: PauseReason? {
        if case let .paused(reason) = phase { return reason }
        return nil
    }

    /// The distance on the course in race mode: the measured distance plus the marker offset.
    var courseDistance: Double { max(distance + courseOffsetM, 0) }

    /// The title of the step at `index` of the plan, or the name of the run without such a step.
    func stepTitle(_ index: Int) -> String {
        stepTitles.indices.contains(index) ? stepTitles[index] : plan.name
    }

    /// `true` when the distance of the run comes from the pod, for the label next to a course marker.
    var measuresWithPod: Bool { distanceSource == .pod }

    /// The value that the live screen shows as its main number: of the target, or the power without a target.
    var mainMeasure: StepMeasure { activeStep?.target.measure ?? .power }

    /// The live value of `measure` in the unit of a target, or `nil` without a fresh reading.
    func liveValue(of measure: StepMeasure) -> Double? {
        switch measure {
        case .power: return livePower
        case .heartRate: return liveHeartRate
        case .pace: return livePace
        }
    }

    /// The goal time on the pre-run screen. The runner can still change it there.
    var goalSec: Double? { phase == .ready ? store.race.choice.goalSec : race?.goalSec }

    /// The state of the recording of this run in the upload queue.
    var recordingState: WatchModel.RecordingState { model.recordingState(of: recorder.identity.runId) }

    /// The state of the recording after the end, or `nil` when the run gave no recording.
    var savedRecording: WatchModel.RecordingState? { finished == nil || queue == nil ? nil : recordingState }

    /// The settings for the goal screen of the pre-run screen.
    var goalStore: WatchSettingsStore { store }

    /// The race projection at this moment, or `nil` outside race mode.
    var projection: RaceProjection? {
        race.map { RaceProjection.project(goal: $0, elapsedSec: elapsed, distanceM: courseDistance) }
    }

    /// The sum of the power gaps of the locked pod in seconds, with the open gap. `0` in a run with watch power.
    var totalPowerGapSeconds: Double {
        guard recorder.identity.powerSource == .pod, phase != .ready else { return 0 }
        return powerGaps.totalGapSeconds(at: elapsed)
    }

    /// The steps of a run that starts at this moment, for the pre-run screen. See ``PowerTargetCheck``.
    var targetCheck: PowerTargetCheck { plan.targetCheck(recording: plannedPowerSource) }

    /// The power source that a start at this moment locks, for the pre-run screen.
    var plannedPowerSource: RecordingPowerSource {
        settings.powerSource.resolveForRun(podConnected: podCheck == .locked)
    }

    /// The pod check on the pre-run screen.
    var podCheck: SensorCheck {
        switch podState {
        case .connected: return .locked
        case .bluetoothOff, .unauthorized: return .unavailable
        case .searching, .connecting, .reconnecting: return .searching
        }
    }

    /// The power check on the pre-run screen. See ``PowerSensorCheck``.
    var powerCheck: PowerSensorCheck {
        PowerSensorCheck(preference: settings.powerSource, hasPairedPod: store.pairedPod != nil, pod: podCheck)
    }

    /// The GPS check on the pre-run screen.
    var gpsCheck: SensorCheck {
        switch location.lock {
        case .locked: return .locked
        case .denied: return .unavailable
        case .off, .searching: return .searching
        }
    }

    /// The heart rate check on the pre-run screen.
    var heartRateCheck: SensorCheck { heartRateReady ? .locked : .searching }

    /// `true` when the three checks on the pre-run screen are ready.
    var allLocked: Bool {
        powerCheck.state == .locked && gpsCheck == .locked && heartRateCheck == .locked
    }

    /// Asks for the Health permission, prepares the workout session and starts the GPS, so the start has no delay.
    func arm() async {
        guard phase == .ready, session == nil, !isArming else { return }
        isArming = true
        defer { isArming = false }
        readBattery()
        if let queue { isUnprotected = !RunJournal.hasSpace(in: queue.journalDirectory) }
        location.start()
        do {
            try await requestAuthorization()
            guard phase == .ready, session == nil else { return }
            let session = try makeSession()
            session.prepare()
            Task { await StartRunIntent.donateNextAction() }
        } catch {
            // The start asks again and shows the error.
        }
    }

    /// Starts the armed run at once, and locks the power source of the settings for the full run.
    func start() async {
        guard phase == .ready else { return }
        phase = .starting
        acceptPress()
        location.start()
        let session: HKWorkoutSession
        do {
            if let prepared = self.session {
                session = prepared
            } else {
                try await requestAuthorization()
                session = try makeSession()
            }
        } catch {
            abortStart(error.localizedDescription)
            return
        }
        guard let builder else {
            abortStart("The workout builder is missing.")
            return
        }

        let start = Date()
        let podConnected = podCheck == .locked
        let powerSource = settings.powerSource.resolveForRun(podConnected: podConnected)
        distanceSource = settings.distanceSource == .pod && podConnected ? .pod : .watch
        race = race == nil ? nil : store.race.goal
        display = store.display(recording: powerSource)
        splitter = DistanceSplitter(unit: display.unit)
        plan = plan.with(steps: plan.targetCheck(recording: powerSource).steps)
        (stepTitles, pages, reps) = Self.tables(plan, completed: [])
        let old = recorder.identity
        recorder = WatchRunRecorder(
            identity: WatchRunIdentity(
                runId: old.runId,
                preparedRunId: old.preparedRunId,
                family: old.family,
                powerSource: powerSource,
                device: old.device,
                startedAt: Int64((start.timeIntervalSince1970 * 1000).rounded()),
                timeZone: TimeZone.autoupdatingCurrent.identifier
            ),
            steps: plan.steps
        )

        session.startActivity(with: start)
        do {
            try await builder.beginCollection(at: start)
        } catch {
            abortStart(error.localizedDescription)
            return
        }
        model.runStarted(runId: recorder.identity.runId)
        if let queue {
            let (identity, steps, name, route, source) = (recorder.identity, plan.steps, plan.name, plan.route, distanceSource)
            journal = RunJournalWriter {
                try RunJournal.start(
                    directory: queue.journalDirectory, identity: identity, steps: steps, name: name,
                    distanceSource: source, route: route
                )
            }
        }
        isUnprotected = journal?.isSaving != true
        if settings.waterLockAtStart {
            WKInterfaceDevice.current().enableWaterLock()
        }
        heartRateReady = true
        powerGaps = PowerGapTracker(limit: 3)
        journaledOpenGap = nil
        readBattery()
        wallStart = start
        clock.start(at: start)
        // A second press of the start button must not end the first step.
        acceptPress()
        phase = .running
        tick()
        startClock()
        Task { await StartRunIntent.donateNextAction() }
    }

    /// Continues an interrupted run: takes over the workout session that the system kept, or starts a new one.
    func resumeInterrupted() async {
        guard phase == .starting, journal != nil else { return }
        location.start()
        do {
            try await requestAuthorization()
        } catch {
            abortStart(error.localizedDescription)
            return
        }
        let now = Date()
        if let recovered = await WorkoutRecovery.take() {
            attach(recovered)
            lastWatchDistance = nil
            if recovered.state == .paused {
                recovered.resume()
            }
        } else {
            do {
                let session = try makeSession()
                session.startActivity(with: now)
                guard let builder else {
                    abortStart("The workout builder is missing.")
                    return
                }
                try await builder.beginCollection(at: now)
            } catch {
                abortStart(error.localizedDescription)
                return
            }
        }
        heartRateReady = true
        readBattery()
        wallStart = now
        clock.start(at: now)
        phase = .running
        tick()
        startClock()
        Task { await StartRunIntent.donateNextAction() }
    }

    /// Closes an armed run without a recording.
    func cancel() {
        guard phase == .ready else { return }
        releaseSensors()
        session?.end()
        clearSession()
        phase = .closed
    }

    /// `true` while a press of the lap button has an effect: in a run without steps, and until the last step ended.
    var canLap: Bool { race == nil && (plan.steps.isEmpty || recorder.state.status != .completed) }

    /// Ends the active step on the next sample, also before its time or its distance is over. In a run without
    /// steps it ends the lap. A second press inside 1 second does not count, and the step machine ignores a press
    /// directly after an automatic end (``StepStateMachine/lateButtonSeconds``). While the step signal shows, a press
    /// only closes it.
    func lap() {
        guard phase == .running, acceptPress() else { return }
        guard stepSignal == nil else {
            closeStepSignal()
            return
        }
        guard canLap else {
            haptics.play(.failure)
            return
        }
        buttonPressed = true
    }

    /// Returns `true` when a press at this moment is not the second half of a double press.
    @discardableResult
    private func acceptPress() -> Bool { presses.accepts(at: ProcessInfo.processInfo.systemUptime) }

    /// Snaps the course distance to the nearest kilometer or mile marker in race mode, closes the split of that marker
    /// at the press, and shows the result.
    func snapMarker() {
        // The press is the end of the split, so the second half of a double press must not move it.
        guard let race, phase == .running, acceptPress() else { return }
        let spacing = display.unit.meters
        guard let offset = CourseMarkerSnap.snap(measuredM: distance, offsetM: courseOffsetM, markerSpacingM: spacing) else {
            haptics.play(.failure)
            flash(.noMarker)
            return
        }
        let press = max(clock.seconds(at: Date()), elapsed)
        courseOffsetM = offset
        splitter.snap(toDistanceM: courseDistance, afterLastSampleSec: press - elapsed)
        splits = splitter.splits
        journal?.appendCourseOffset(offset, atSec: press)
        haptics.play(.stepChange)
        flash(.snapped(MarkerSnap(
            marker: Int((courseDistance / spacing).rounded()),
            split: splitter.lastSplit,
            projection: RaceProjection.project(goal: race, elapsedSec: press, distanceM: courseDistance),
            measuredM: distance,
            markerM: courseDistance
        )))
    }

    /// The primary action of a running run, for the Action button and the double tap.
    ///
    /// In race mode it snaps to a course marker. In each other run it is ``lap()``.
    func primaryAction() {
        guard phase == .running else { return }
        if race != nil {
            snapMarker()
        } else {
            lap()
        }
    }

    /// Pauses the run. The moving time and the samples stop until ``resume()``.
    func pause(_ reason: PauseReason = .manual) {
        guard phase == .running, clock.isRunning else { return }
        clock.stop(at: Date())
        elapsed = clock.base
        phase = .paused(reason)
        closeStepSignal()
        session?.pause()
        haptics.play(.pause)
    }

    /// Continues a paused run.
    func resume() {
        guard case .paused = phase else { return }
        autoPause.reset()
        targetAlerts.interrupt()
        follower?.resume()
        clock.start(at: Date())
        phase = .running
        session?.resume()
        haptics.play(.stepChange)
    }

    /// Ends the run: puts the recording in the upload queue on disk, then saves the workout to
    /// Apple Health. The upload runs in the background, so the end never waits for the network.
    func end() async {
        guard phase == .running || pauseReason != nil, let session, let builder else { return }
        if phase == .running { tick() }
        phase = .ending
        clockTask?.cancel()
        clockTask = nil
        closePowerGaps()
        let queued = queueRecording()
        releaseSensors()
        haptics.play(queued ? .workoutEnd : .failure)
        session.end()
        var healthSaved = false
        do {
            try await builder.endCollection(at: Date())
            healthSaved = try await builder.finishWorkout() != nil
        } catch {
            healthSaved = false
        }
        phase = .ended(healthSaved: healthSaved)
        clearSession()
    }

    /// Deletes the run: removes the journal and the workout. The watch keeps no recording.
    func discard() {
        guard phase == .running || pauseReason != nil else { return }
        clockTask?.cancel()
        clockTask = nil
        // The journal goes first, so the look for interrupted runs after the run does not find it.
        journal?.discard()
        journal = nil
        releaseSensors()
        session?.end()
        builder?.discardWorkout()
        clearSession()
        phase = .closed
    }

    /// Loads the route of the run off the main actor, and looks again for a file that is not there yet.
    ///
    /// The follower first takes the positions of the run up to now, so it knows the right leg of the route.
    private func loadRoute() {
        guard let file = plan.route else { return }
        model.routeInUse = file
        tasks.append(Task { [weak self, model] in
            while !Task.isCancelled {
                guard let trace = self?.routeTrace else { return }
                let loaded = await Task.detached(priority: .utility) { () -> RouteFollower? in
                    guard let line = model.route(file)?.line else { return nil }
                    var follower = RouteFollower(line: line)
                    follower.replay(trace)
                    return follower
                }.value
                if var loaded {
                    guard let self, !Task.isCancelled else { return }
                    loaded.replay(self.routeTrace.dropFirst(trace.count))
                    loaded.resume()
                    self.routeTrace = []
                    self.follower = loaded
                    return
                }
                try? await Task.sleep(for: .seconds(Self.routeRetrySeconds))
            }
        })
    }

    /// Moves the place on the route, after the recorder and the journal took the sample.
    ///
    /// `cuePlays` is `true` when a step haptic plays in this tick. The off-route haptic then waits for the next one.
    /// Returns `true` when the off-route haptic plays.
    private func followRoute(_ location: CLLocation?, at now: Date, cuePlays: Bool) -> Bool {
        guard follower != nil else {
            if plan.route != nil, let location {
                let point = GeoPoint(lat: location.coordinate.latitude, lon: location.coordinate.longitude)
                routeTrace.append(RunPosition(elapsedSec: elapsed, point: point, accuracyM: location.horizontalAccuracy))
            }
            return false
        }
        let fix = location.map {
            RouteFix(
                time: $0.timestamp.timeIntervalSince1970, lat: $0.coordinate.latitude, lon: $0.coordinate.longitude,
                accuracyM: $0.horizontalAccuracy, courseDegrees: self.location.course(at: now)
            )
        }
        guard follower?.update(fix: fix, now: now.timeIntervalSince1970) == true, !cuePlays else { return false }
        haptics.play(.failure)
        follower?.alertPlayed(at: now.timeIntervalSince1970)
        return true
    }

    private func listenToPod() {
        tasks.append(Task { [weak self, pod] in
            for await state in pod.states() {
                self?.podState = state
            }
        })
        tasks.append(Task { [weak self, pod] in
            for await sample in pod.samples() {
                self?.receivePodPower(sample)
            }
        })
        tasks.append(Task { [weak self, pod] in
            for await sample in pod.strideSamples() {
                self?.podStride = sample
            }
        })
        pod.start()
    }

    private func requestAuthorization() async throws {
        try await healthStore.requestAuthorization(
            toShare: [HKObjectType.workoutType(), HKQuantityType(.distanceWalkingRunning)],
            read: [
                HKQuantityType(.heartRate),
                HKQuantityType(.runningPower),
                HKQuantityType(.runningSpeed),
                HKQuantityType(.distanceWalkingRunning),
            ]
        )
    }

    /// Creates a running workout session with its live builder, and attaches it to this run.
    private func makeSession() throws -> HKWorkoutSession {
        let configuration = HKWorkoutConfiguration()
        configuration.activityType = .running
        configuration.locationType = .outdoor
        let session = try HKWorkoutSession(healthStore: healthStore, configuration: configuration)
        attach(session)
        return session
    }

    private func attach(_ session: HKWorkoutSession) {
        let builder = session.associatedWorkoutBuilder()
        builder.dataSource = HKLiveWorkoutDataSource(healthStore: healthStore, workoutConfiguration: session.workoutConfiguration)
        let bridge = WorkoutSessionBridge { [weak self] update in
            Task { @MainActor in self?.receive(update) }
        }
        session.delegate = bridge
        builder.delegate = bridge
        self.session = session
        self.builder = builder
        self.bridge = bridge
    }

    private func clearSession() {
        session = nil
        builder = nil
        bridge = nil
    }

    /// Writes the recording to the upload queue and removes the journal. Returns `false` when the
    /// queue refused the recording. The model then keeps the recording and tries again.
    private func queueRecording() -> Bool {
        let run: FinishedWatchRun
        do {
            run = try recorder.finish()
        } catch {
            return false
        }
        finished = run
        totals = RunTotals.of(run.recording)
        guard let queue else { return false }
        let queued = model.queueRecording(run, in: queue, journal: journal)
        journal = nil
        return queued
    }

    /// Stops the pod, the GPS, the battery monitoring and every task of the session.
    private func releaseSensors() {
        clockTask?.cancel()
        clockTask = nil
        WKInterfaceDevice.current().isBatteryMonitoringEnabled = false
        pod.stop()
        location.stop()
        model.runEnded()
        tasks.forEach { $0.cancel() }
        tasks = []
        cardTask?.cancel()
        cardTask = nil
        completedCard = nil
        closeStepSignal()
        closeTargetAlert()
        closeMarkerFlash()
    }

    /// Ends a start that failed: releases the sensors, and ends the workout session.
    private func abortStart(_ message: String) {
        releaseSensors()
        session?.end()
        builder?.discardWorkout()
        clearSession()
        phase = .failed(message)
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

    /// Records one sample while the run runs, and checks the auto-pause.
    ///
    /// The pod gives power, speed and cadence when it read them in the last 3 seconds.
    private func tick() {
        let now = Date()
        let podPowerFresh = podPower.map { now.timeIntervalSince($0.timestamp) <= 3 } ?? false
        let stride = podStride.flatMap { now.timeIntervalSince($0.timestamp) <= 3 ? $0 : nil }
        let rawPodSpeed = stride?.metersPerSecond
        let podReading = settings.calibration.apply(
            to: PodReading(speedMps: rawPodSpeed, distanceM: nil, powerW: podPowerFresh ? podPower?.watts : nil)
        )
        let podSpeed = podReading.speedMps
        checkAutoPause(at: now, speed: podSpeed ?? location.speed(at: now) ?? sensors.speed.value(at: now.timeIntervalSince1970))

        guard phase == .running || phase == .ending, clock.isRunning else { return }
        elapsed = clock.seconds(at: now)
        updateDistance(rawPodSpeed: rawPodSpeed)
        trackPowerGap()
        if lastBatteryRead.map({ now.timeIntervalSince($0) >= 30 }) ?? true {
            readBattery()
        }

        let time = now.timeIntervalSince1970
        let power: Double?
        switch recorder.identity.powerSource {
        case .pod: power = podReading.powerW
        case .watch: power = sensors.power.value(at: time)
        }
        let fix = location.fix(at: now)
        let sample = WatchRunSample(
            elapsedSec: elapsed,
            distanceM: distance,
            powerW: power,
            heartRateBpm: sensors.heartRate.value(at: time),
            speedMps: podSpeed ?? sensors.speed.value(at: time),
            cadenceSpm: stride.map { Double($0.cadence) },
            altitudeM: fix.flatMap { $0.verticalAccuracy >= 0 ? $0.altitude : nil },
            lat: fix?.coordinate.latitude,
            lon: fix?.coordinate.longitude,
            horizontalAccuracyM: fix?.horizontalAccuracy,
            buttonPressed: buttonPressed
        )
        let countBefore = recorder.sampleCount
        let events = recorder.record(sample)
        journal?.append(sample)
        isUnprotected = journal?.isSaving != true
        updateLiveReadings(at: now, podSpeed: podSpeed)
        if recorder.sampleCount > countBefore {
            // The recorder drops a second sample of one second, and a press in that sample must reach the next one.
            buttonPressed = false
        }
        let smoothed = smoothing.add(second: Int(elapsed.rounded(.down)), value: recorder.lastPowerW)
        livePower = hasFreshPower(at: now) ? smoothed : nil
        splitter.record(
            elapsedSec: elapsed, distanceM: race == nil ? distance : courseDistance, powerW: power, heartRateBpm: sample.heartRateBpm
        )
        if splitter.splits.count != splits.count { splits = splitter.splits }
        if !events.isEmpty { reps = RepTable(steps: plan.steps, completed: recorder.completedSteps) }
        let cue = RunCue.cue(for: events)
        if let cue { play(cue) }
        let isOffRouteAlert = followRoute(fix, at: now, cuePlays: cue != nil)
        checkTarget(isBlocked: cue != nil || isOffRouteAlert)
    }

    /// Plays a haptic for a value that stays outside the target of the step. See ``TargetAlerts``.
    private func checkTarget(isBlocked: Bool) {
        guard settings.targetAlerts else { return }
        let alert = targetAlerts.update(
            zone: activeStep?.target.zone(of: liveValue(of: mainMeasure)) ?? .none,
            stepSeconds: elapsed - recorder.state.stepStartElapsedSec,
            at: elapsed,
            isBlocked: isBlocked
        )
        switch alert {
        case .over:
            haptics.play(.overTarget)
            showTargetAlert(.over)
        case .under:
            haptics.play(.underTarget)
            showTargetAlert(.under)
        case nil: break
        }
    }

    private func showTargetAlert(_ zone: TargetZoneStatus) {
        targetAlert = zone
        alertTask?.cancel()
        alertTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.targetAlertSeconds))
            guard !Task.isCancelled else { return }
            self?.targetAlert = nil
        }
    }

    /// Removes the alert of a step that ended.
    private func closeTargetAlert() {
        alertTask?.cancel()
        alertTask = nil
        targetAlert = nil
    }

    /// Updates the heart rate and the pace of the live screen. An old reading of a sensor gives no value.
    private func updateLiveReadings(at now: Date, podSpeed: Double?) {
        let time = now.timeIntervalSince1970
        liveHeartRate = sensors.heartRate.value(at: time)
        speed = podSpeed ?? sensors.speed.value(at: time)
        let average = speedSmoothing.add(second: Int(elapsed.rounded(.down)), value: speed)
        livePace = speed == nil ? nil : average.flatMap { $0 > 0.5 ? 1000 / $0 : nil }
    }

    /// `false` when the locked power source sent nothing for too long.
    private func hasFreshPower(at now: Date) -> Bool {
        switch recorder.identity.powerSource {
        case .pod: return podGapSeconds == nil
        case .watch: return sensors.power.value(at: now.timeIntervalSince1970) != nil
        }
    }

    /// Plays the haptic of a step change or a lap, and shows it: the signal of a new step fills the screen, and the
    /// card of a lap or of the last step covers the lower rows.
    private func play(_ cue: RunCue) {
        let ended = recorder.completedSteps.last
        closeTargetAlert()
        switch cue {
        case let .stepStarted(index, _):
            haptics.play(.stepChange)
            if let ended, plan.steps.indices.contains(index) {
                showStepSignal(StepChange(ended: ended, nextIndex: index))
                return
            }
        case .workoutCompleted:
            haptics.play(.workoutEnd)
            closeStepSignal()
        }
        if let ended { showCompletedCard(ended) }
    }

    private func showStepSignal(_ change: StepChange) {
        stepSignal = change
        signalTask?.cancel()
        signalTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.stepSignalSeconds))
            guard !Task.isCancelled else { return }
            self?.stepSignal = nil
        }
    }

    /// Goes back to the live screen before the signal ends by itself.
    func closeStepSignal() {
        signalTask?.cancel()
        signalTask = nil
        stepSignal = nil
    }

    /// Keeps the newest pod power reading, and adds it to the gap tracker of a run with pod power.
    ///
    /// The tracker works on moving time. Each reading counts at the moving second of its own
    /// timestamp, so a late sample never hides a reading and a gap starts at the last reading.
    /// The journal gets each closed gap, so a resume after a crash keeps it.
    private func receivePodPower(_ reading: PowerSample) {
        podPower = reading
        guard recorder.identity.powerSource == .pod else { return }
        switch phase {
        case .running, .paused:
            break
        default:
            return
        }
        guard let gap = powerGaps.record(at: clock.seconds(at: reading.timestamp)) else { return }
        journal?.appendPowerGap(start: gap.start, end: gap.start + gap.length)
    }

    /// Updates the live power gap of the locked pod. The journal gets each gap once when it opens.
    private func trackPowerGap() {
        guard recorder.identity.powerSource == .pod else {
            podGapSeconds = nil
            return
        }
        podGapSeconds = powerGaps.openGap(at: elapsed)
        guard podGapSeconds != nil, journaledOpenGap != powerGaps.lastReading else { return }
        journaledOpenGap = powerGaps.lastReading
        journal?.appendPowerGap(start: powerGaps.lastReading, end: nil)
    }

    /// Closes the open power gap at the end of the run, so the summary shows the full gap.
    private func closePowerGaps() {
        if recorder.identity.powerSource == .pod {
            powerGaps.finish(at: elapsed)
        }
        podGapSeconds = nil
    }

    /// Reads the battery level of the watch and Low Power Mode.
    private func readBattery() {
        let device = WKInterfaceDevice.current()
        device.isBatteryMonitoringEnabled = true
        battery = WatchBatteryStatus(
            level: Double(device.batteryLevel),
            lowPowerMode: ProcessInfo.processInfo.isLowPowerModeEnabled
        )
        lastBatteryRead = Date()
    }

    /// Adds the distance since the last sample from the locked source.
    /// The pod integrator applies the calibration, so it takes the speed as the pod sends it.
    private func updateDistance(rawPodSpeed: Double?) {
        let pending = pendingWatchMeters
        pendingWatchMeters = 0
        switch distanceSource {
        case .pod:
            podDistance.add(elapsedSec: elapsed, speedMps: rawPodSpeed)
            if rawPodSpeed == nil { watchMeters += pending }
        case .watch:
            watchMeters += pending
        }
        let measured = distanceBase + watchMeters + (distanceSource == .pod ? podDistance.meters : 0)
        distance = max(distance, measured)
    }

    private func checkAutoPause(at now: Date, speed: Double?) {
        guard autoPauseEnabled, let wallStart else { return }
        switch phase {
        case .running, .paused(.auto):
            break
        default:
            return
        }
        switch autoPause.update(speedMps: speed, at: now.timeIntervalSince(wallStart)) {
        case .paused:
            pause(.auto)
        case .resumed:
            resume()
        case nil:
            break
        }
    }

    /// Shows the card of the lap or the last step that ended, over the lower rows of the live screen.
    private func showCompletedCard(_ summary: WatchStepSummary) {
        completedCard = summary
        cardTask?.cancel()
        cardTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.completedCardSeconds))
            guard !Task.isCancelled else { return }
            self?.completedCard = nil
        }
    }

    /// Goes back to the page before the result of a marker ends by itself.
    func closeMarkerFlash() {
        flashTask?.cancel()
        flashTask = nil
        markerFlash = nil
    }

    private func flash(_ value: MarkerFlash) {
        markerFlash = value
        flashTask?.cancel()
        flashTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled else { return }
            self?.markerFlash = nil
        }
    }

    private func receive(_ update: WorkoutUpdate) {
        let time = Date().timeIntervalSince1970
        switch update {
        case let .heartRate(value):
            sensors.heartRate.add(value, at: time)
        case let .watchPower(value):
            sensors.power.add(value, at: time)
        case let .distance(value):
            if let last = lastWatchDistance {
                pendingWatchMeters += max(0, value - last)
            }
            lastWatchDistance = value
        case let .speed(value):
            sensors.speed.add(value, at: time)
        case let .sessionState(state):
            switch state {
            case .prepared, .running:
                heartRateReady = true
            case .ended, .stopped:
                if phase == .running || pauseReason != nil { fail("Workout stopped.") }
            default:
                break
            }
        case let .failure(message):
            fail(message)
        }
    }

    /// Keeps the samples up to now, queues the recording and ends the session.
    private func fail(_ message: String) {
        guard phase == .running || pauseReason != nil else { return }
        if phase == .running { tick() }
        clockTask?.cancel()
        clockTask = nil
        phase = .ending
        closePowerGaps()
        _ = queueRecording()
        releaseSensors()
        haptics.play(.failure)
        session?.end()
        builder?.discardWorkout()
        clearSession()
        phase = .failed(message)
    }
}

/// The workout session that the system kept after a crash of the application.
///
/// watchOS calls ``WatchAppDelegate/handleActiveWorkoutRecovery()`` at the launch after the crash.
/// The delegate starts the recovery at once, so the session keeps its data until the runner
/// chooses. A resume takes the session over, and a save as is ends it.
@MainActor
enum WorkoutRecovery {
    private static let healthStore = HKHealthStore()
    private static var recovery: Task<HKWorkoutSession?, Never>?

    /// Starts the recovery of the kept workout session. A second call does nothing.
    static func recover() {
        guard recovery == nil else { return }
        recovery = Task { try? await healthStore.recoverActiveWorkoutSession() }
    }

    /// Returns the recovered workout session once, or `nil` when the system kept no session.
    static func take() async -> HKWorkoutSession? {
        recover()
        let task = recovery
        recovery = nil
        return await task?.value
    }

    /// Ends the session of a launch without an interrupted run, for example after a crash on the pre-run screen.
    ///
    /// The system keeps that session, and then each press of the Action button goes to a run that does not exist.
    /// When `isIdle` is `false` after the recovery, a new run started, and the system ends the old session itself.
    static func endUnusedSession(isIdle: () -> Bool) async {
        guard let session = await take(), isIdle() else { return }
        if session.startDate == nil {
            session.associatedWorkoutBuilder().discardWorkout()
            session.end()
        } else {
            await finish(session)
        }
    }

    /// Ends the recovered session and saves its workout to Apple Health. Without a recovered session it does nothing.
    static func finishRecoveredSession() async {
        guard let session = await take() else { return }
        await finish(session)
    }

    private static func finish(_ session: HKWorkoutSession) async {
        let builder = session.associatedWorkoutBuilder()
        session.end()
        _ = try? await builder.endCollection(at: Date())
        _ = try? await builder.finishWorkout()
    }
}
