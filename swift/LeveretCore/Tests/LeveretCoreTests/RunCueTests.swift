import LeveretCore
import Testing

@Test func theFirstStepHasNoCue() {
    #expect(RunCue.cue(for: [.stepStarted(stepIndex: 0, stepName: "Warm-up", elapsedSec: 0)]) == nil)
    #expect(RunCue.cue(for: []) == nil)
}

@Test func aStepChangeGivesOneCueForTheLastStartedStep() {
    let events: [StepEvent] = [
        .stepCompleted(stepIndex: 0, stepName: "Warm-up", elapsedSec: 600),
        .stepStarted(stepIndex: 1, stepName: "Rep 1", elapsedSec: 600),
        .stepCompleted(stepIndex: 1, stepName: "Rep 1", elapsedSec: 600),
        .stepStarted(stepIndex: 2, stepName: "Easy", elapsedSec: 600),
    ]
    #expect(RunCue.cue(for: events) == .stepStarted(stepIndex: 2, stepName: "Easy"))
}

@Test func theEndOfTheWorkoutWinsOverAStepStart() {
    let events: [StepEvent] = [
        .stepCompleted(stepIndex: 2, stepName: "Cool-down", elapsedSec: 900),
        .workoutCompleted(elapsedSec: 900),
    ]
    #expect(RunCue.cue(for: events) == .workoutCompleted)
}
