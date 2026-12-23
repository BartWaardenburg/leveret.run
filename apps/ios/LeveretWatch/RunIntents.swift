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
    /// The first press starts a run of the style.
    case start(LeveretWorkoutStyle)
    /// A press on the pre-run screen starts the run. A press during a run ends the step or the lap, or sets a
    /// race marker.
    case primaryAction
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

/// Starts a run from the Action button.
///
/// The system performs this intent only without a workout session. From the prepared session of the pre-run
/// screen on, it performs the next action, so each run gives that to the system with ``donateNextAction()``.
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

    /// Makes ``RunActionIntent`` the action of the next presses, also for a run that starts from the screen.
    static func donateNextAction() async {
        _ = try? await StartRunIntent(style: .nextRun).donate(result: .result(actionButtonIntent: RunActionIntent()))
    }
}

/// Starts the armed run when the runner presses the Action button on the pre-run screen. During a run, a press
/// ends the step or the lap, or sets a race marker.
struct RunActionIntent: AppIntent {
    static let title: LocalizedStringResource = "Lap"
    static let isDiscoverable = false

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult {
        RunCommandRouter.shared.send(.primaryAction)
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
