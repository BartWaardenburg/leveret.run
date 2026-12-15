import LeveretCore
import Testing

private let timedSteps = [
    WorkoutStep(name: "Warm-up", end: .seconds(600), targetPower: PowerRange(lower: 180, upper: 220)),
    WorkoutStep(name: "Rep", end: .seconds(120), targetPower: PowerRange(lower: 300, upper: 320)),
    WorkoutStep(name: "Cool-down", end: .seconds(300)),
]

@Test(arguments: [
    (0.0, 0),
    (599.9, 0),
    (600.0, 1),
    (719.0, 1),
    (720.0, 2),
    (1019.9, 2),
])
func activeStepForElapsedTime(elapsed: Double, expected: Int) {
    #expect(activeStepIndex(in: timedSteps, at: elapsed) == expected)
}

@Test func noActiveStepAfterTheLastStep() {
    #expect(activeStepIndex(in: timedSteps, at: 1020) == nil)
}

@Test func noActiveStepBeforeTheStartOrForInvalidTime() {
    #expect(activeStepIndex(in: timedSteps, at: -1) == nil)
    #expect(activeStepIndex(in: timedSteps, at: .nan) == nil)
    #expect(activeStepIndex(in: timedSteps, at: .infinity) == nil)
}

@Test func noActiveStepForAnEmptyList() {
    #expect(activeStepIndex(in: [], at: 0) == nil)
}

@Test func zeroLengthStepIsSkipped() {
    let steps = [
        WorkoutStep(name: "Empty", end: .seconds(0)),
        WorkoutStep(name: "Run", end: .seconds(60)),
    ]
    #expect(activeStepIndex(in: steps, at: 0) == 1)
}

@Test func stepThatDoesNotEndOnTimeStopsTheSearch() {
    let steps = [
        WorkoutStep(name: "Warm-up", end: .seconds(60)),
        WorkoutStep(name: "Rep", end: .metres(400)),
        WorkoutStep(name: "Rest", end: .seconds(90)),
    ]
    #expect(activeStepIndex(in: steps, at: 30) == 0)
    #expect(activeStepIndex(in: steps, at: 61) == nil)
    #expect(activeStepIndex(in: [WorkoutStep(name: "Open", end: .manual)], at: 0) == nil)
}

@Test func powerRangeOrdersItsBoundsAndIncludesThem() {
    let range = PowerRange(lower: 320, upper: 300)
    #expect(range.lower == 300)
    #expect(range.upper == 320)
    #expect(range.contains(300))
    #expect(range.contains(320))
    #expect(!range.contains(321))
}
