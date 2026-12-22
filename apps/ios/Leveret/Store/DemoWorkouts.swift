import Foundation
import LeveretCore

/// One workout of the demo plan.
struct DemoWorkout: Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let family: RecordingFamily
    let steps: [PreparedStep]

    var title: WorkoutTitle { WorkoutTitle(name: name, family: family) }
    var source: WorkoutSource { .template(templateId: id, values: [:]) }
}

/// The workouts of the demo, which has no server to compile a template.
///
/// The power targets are shares of the critical power `cp`, rounded to 5 W.
enum DemoWorkouts {
    static func all(cp: Double) -> [DemoWorkout] {
        [
            DemoWorkout(id: "easy-45", name: "Easy 45", family: .easy, steps: easy(minutes: 45, cp: cp)),
            DemoWorkout(id: "easy-60", name: "Easy 60", family: .easy, steps: easy(minutes: 60, cp: cp)),
            DemoWorkout(id: "reps-5x3", name: "5 x 3 min", family: .reps, steps: reps(count: 5, work: .time(seconds: 180), rest: 120, low: 1.05, high: 1.12, cp: cp)),
            DemoWorkout(id: "reps-6x800", name: "6 x 800 m", family: .reps, steps: reps(count: 6, work: .distance(meters: 800), rest: 90, low: 1.08, high: 1.15, cp: cp)),
            DemoWorkout(id: "steady-3x10", name: "3 x 10 min steady", family: .steadyHard, steps: reps(count: 3, work: .time(seconds: 600), rest: 180, low: 0.95, high: 1.0, cp: cp)),
            DemoWorkout(id: "long-24", name: "24 km long", family: .long, steps: long(km: 24, cp: cp)),
            DemoWorkout(id: "long-18", name: "18 km long", family: .long, steps: long(km: 18, cp: cp)),
            DemoWorkout(id: "test-3-12", name: "CP test 3 and 12", family: .test, steps: test(cp: cp)),
        ]
    }

    private static func watts(_ share: Double, cp: Double) -> Double {
        (share * cp / 5).rounded() * 5
    }

    private static func warmUp(_ cp: Double) -> PreparedStep {
        PreparedStep(name: "Warm-up", kind: .warmUp, end: .time(seconds: 900), target: .power(minWatts: watts(0.65, cp: cp), maxWatts: watts(0.78, cp: cp)))
    }

    private static func coolDown(_ cp: Double) -> PreparedStep {
        PreparedStep(name: "Cool-down", kind: .coolDown, end: .time(seconds: 600), target: .power(minWatts: watts(0.6, cp: cp), maxWatts: watts(0.75, cp: cp)))
    }

    private static func easy(minutes: Double, cp: Double) -> [PreparedStep] {
        [
            PreparedStep(name: "Easy", kind: .work, end: .time(seconds: minutes * 60), target: .power(minWatts: watts(0.7, cp: cp), maxWatts: watts(0.8, cp: cp))),
        ]
    }

    private static func reps(count: Int, work: PreparedStepEnd, rest: Double, low: Double, high: Double, cp: Double) -> [PreparedStep] {
        var steps = [warmUp(cp)]
        for index in 1...count {
            steps.append(PreparedStep(name: "Rep \(index)", kind: .work, end: work, target: .power(minWatts: watts(low, cp: cp), maxWatts: watts(high, cp: cp))))
            if index < count {
                steps.append(PreparedStep(name: "Easy", kind: .recovery, end: .time(seconds: rest), target: .none))
            }
        }
        steps.append(coolDown(cp))
        return steps
    }

    private static func long(km: Double, cp: Double) -> [PreparedStep] {
        [
            PreparedStep(name: "Warm-up", kind: .warmUp, end: .distance(meters: 2000), target: .power(minWatts: watts(0.65, cp: cp), maxWatts: watts(0.75, cp: cp))),
            PreparedStep(name: "Steady", kind: .work, end: .distance(meters: (km - 4) * 1000), target: .power(minWatts: watts(0.76, cp: cp), maxWatts: watts(0.84, cp: cp))),
            PreparedStep(name: "Cool-down", kind: .coolDown, end: .distance(meters: 2000), target: .power(minWatts: watts(0.6, cp: cp), maxWatts: watts(0.72, cp: cp))),
        ]
    }

    private static func test(cp: Double) -> [PreparedStep] {
        [
            warmUp(cp),
            PreparedStep(name: "3 min all out", kind: .work, end: .time(seconds: 180), target: .none),
            PreparedStep(name: "Easy", kind: .recovery, end: .time(seconds: 1800), target: .none),
            PreparedStep(name: "12 min all out", kind: .work, end: .time(seconds: 720), target: .none),
            coolDown(cp),
        ]
    }
}
