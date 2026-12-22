import AppIntents
import WatchKit

/// The run that the Action button starts on Apple Watch Ultra.
enum LeveretWorkoutStyle: String, AppEnum {
    /// The first prepared run, or an open run without a prepared run.
    case nextRun
    case freeRun
    case halfMarathon

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Leveret run"
    static let caseDisplayRepresentations: [LeveretWorkoutStyle: DisplayRepresentation] = [
        .nextRun: "Next run",
        .freeRun: "Open run",
        .halfMarathon: "Half marathon",
    ]
}

/// A command from the Action button or the side buttons for the run on the watch.
enum RunCommand: Equatable {
    /// The first press starts a run of the style. A press during a run is the primary action.
    case start(LeveretWorkoutStyle)
    case pause
    case resume
}

/// Delivers the commands of the system intents to the root view.
///
/// The system can perform an intent before the root view appears, for example when the Action
/// button launches the application. The router keeps that command until the view connects.
@MainActor
final class RunCommandRouter {
    static let shared = RunCommandRouter()

    private var handler: ((RunCommand) -> Void)?
    private var waiting: RunCommand?

    /// Sends `command` to the root view, or keeps it until the root view connects.
    func send(_ command: RunCommand) {
        if let handler {
            handler(command)
        } else {
            waiting = command
        }
    }

    /// Connects the root view, and delivers a command that arrived before.
    func connect(_ handler: @escaping (RunCommand) -> Void) {
        self.handler = handler
        if let waiting {
            self.waiting = nil
            handler(waiting)
        }
    }
}

/// Starts a run from the Action button. A press during a run snaps a race marker or ends a button step.
struct StartRunIntent: StartWorkoutIntent {
    static let title: LocalizedStringResource = "Start run"

    @Parameter(title: "Run")
    var workoutStyle: LeveretWorkoutStyle

    static var suggestedWorkouts: [StartRunIntent] {
        LeveretWorkoutStyle.allCases.map { StartRunIntent(style: $0) }
    }

    var displayRepresentation: DisplayRepresentation {
        LeveretWorkoutStyle.caseDisplayRepresentations[workoutStyle] ?? "Run"
    }

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        RunCommandRouter.shared.send(.start(workoutStyle))
        return .result()
    }
}

/// Pauses the run when the runner presses the Action button and the side button together.
struct PauseRunIntent: PauseWorkoutIntent {
    static let title: LocalizedStringResource = "Pause run"

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        RunCommandRouter.shared.send(.pause)
        return .result()
    }
}

/// Resumes the paused run when the runner presses the Action button and the side button together.
struct ResumeRunIntent: ResumeWorkoutIntent {
    static let title: LocalizedStringResource = "Resume run"

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        RunCommandRouter.shared.send(.resume)
        return .result()
    }
}

/// Recovers the workout session after a crash, as soon as watchOS asks for it at the launch.
final class WatchAppDelegate: NSObject, WKApplicationDelegate {
    func handleActiveWorkoutRecovery() {
        Task { @MainActor in WorkoutRecovery.recover() }
    }
}
