import LeveretCore
import Testing

private func exactCurve(cp: Double, wPrime: Double, durations: [Int]) -> [PowerCurvePoint] {
    durations.map { PowerCurvePoint(durationSec: $0, watts: cp + wPrime / Double($0)) }
}

@Test func anExactCurveGivesItsOwnCriticalPower() throws {
    let points = exactCurve(cp: 285, wPrime: 18_000, durations: [180, 300, 600, 900])
    let fit = try #require(CriticalPowerFit.fit(points))
    #expect(abs(fit.cpWatts - 285) < 1e-6)
    #expect(abs(fit.wPrimeJoules - 18_000) < 1e-3)
    #expect(fit.standardErrorPct < 1e-6)
    #expect(fit.effortCount == 4)
    #expect(abs(fit.watts(at: 300) - 345) < 1e-6)
}

@Test func effortsOutsideTwoToFifteenMinutesDoNotCount() {
    // Only 300 s and 600 s are in the window, so the fit has too few efforts.
    let points = exactCurve(cp: 285, wPrime: 18_000, durations: [5, 60, 300, 600, 1200, 3600])
    #expect(CriticalPowerFit.fit(points) == nil)
}

@Test func theBestPowerForEachDurationCounts() throws {
    var points = exactCurve(cp: 280, wPrime: 20_000, durations: [180, 360, 720])
    points.append(PowerCurvePoint(durationSec: 360, watts: 100))
    let fit = try #require(CriticalPowerFit.fit(points))
    #expect(abs(fit.cpWatts - 280) < 1e-6)
}

@Test func aFlatCurveIsRefused() {
    // A flat curve gives W' = 0, which is below 1000 J.
    let points = [180, 300, 600].map { PowerCurvePoint(durationSec: $0, watts: 250) }
    #expect(CriticalPowerFit.fit(points) == nil)
}

@Test func aNoisyCurveIsRefused() {
    let points = [
        PowerCurvePoint(durationSec: 180, watts: 420),
        PowerCurvePoint(durationSec: 240, watts: 300),
        PowerCurvePoint(durationSec: 600, watts: 360),
        PowerCurvePoint(durationSec: 900, watts: 250),
    ]
    #expect(CriticalPowerFit.fit(points) == nil)
}

@Test func theEnvelopeKeepsTheBestWattsForEachDuration() {
    let envelope = CriticalPowerFit.envelope([
        [PowerCurvePoint(durationSec: 60, watts: 380), PowerCurvePoint(durationSec: 300, watts: 320)],
        [PowerCurvePoint(durationSec: 60, watts: 395), PowerCurvePoint(durationSec: 1200, watts: 290)],
        [PowerCurvePoint(durationSec: 0, watts: 999), PowerCurvePoint(durationSec: 300, watts: -1)],
    ])
    #expect(envelope == [
        PowerCurvePoint(durationSec: 60, watts: 395),
        PowerCurvePoint(durationSec: 300, watts: 320),
        PowerCurvePoint(durationSec: 1200, watts: 290),
    ])
}
