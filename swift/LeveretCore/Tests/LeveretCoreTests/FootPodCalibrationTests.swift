import LeveretCore
import Testing

@Test func theFactorStaysFromPointEightToOnePointTwo() {
    #expect(CalibrationFactor(0.5).value == 0.8)
    #expect(CalibrationFactor(1.5).value == 1.2)
    #expect(CalibrationFactor(1.0124).value == 1.012)
    #expect(CalibrationFactor(.nan).value == 1)
    #expect(CalibrationFactor(.infinity).value == 1)
    #expect(CalibrationFactor.standard.value == 1)
}

@Test func aStepChangesTheFactorByOneThousandth() {
    #expect(CalibrationFactor(1).stepped(by: 1).value == 1.001)
    #expect(CalibrationFactor(1).stepped(by: -3).value == 0.997)
    #expect(CalibrationFactor(1.2).stepped(by: 1).value == 1.2)
    #expect(CalibrationFactor(0.8).stepped(by: -1).value == 0.8)
    #expect(CalibrationFactor(1.012).text == "1.012")
    #expect(CalibrationFactor(1).text == "1.000")
}

@Test func theSuggestedFactorScalesTheCurrentFactorByKnownOverPod() {
    #expect(CalibrationFactor(1).suggestedFactor(knownKm: 5, podKm: 4.9) == 1.020)
    #expect(CalibrationFactor(1.02).suggestedFactor(knownKm: 10, podKm: 10) == 1.02)
    #expect(CalibrationFactor(1).suggestedFactor(knownKm: 4.9, podKm: 5) == 0.98)
}

@Test func theSuggestedFactorAcceptsTheEndsOfTheRangeAfterRounding() {
    #expect(4.86 / 4.05 > CalibrationFactor.maximum)
    #expect(CalibrationFactor(1).suggestedFactor(knownKm: 4.86, podKm: 4.05) == 1.2)
    #expect(CalibrationFactor(1).suggestedFactor(knownKm: 4, podKm: 5) == 0.8)
    #expect(CalibrationFactor(1).suggestedFactor(knownKm: 4.86, podKm: 4.04) == nil)
}

@Test func theSuggestedFactorRefusesAWrongDistance() {
    #expect(CalibrationFactor(1).suggestedFactor(knownKm: 0, podKm: 5) == nil)
    #expect(CalibrationFactor(1).suggestedFactor(knownKm: 5, podKm: 0) == nil)
    #expect(CalibrationFactor(1).suggestedFactor(knownKm: -5, podKm: 5) == nil)
    #expect(CalibrationFactor(1).suggestedFactor(knownKm: .nan, podKm: 5) == nil)
    #expect(CalibrationFactor(1).suggestedFactor(knownKm: 10, podKm: 5) == nil)
    #expect(CalibrationFactor(1).suggestedFactor(knownKm: 5, podKm: 10) == nil)
}

@Test func theFactorScalesDistanceAndSpeedButNeverPower() {
    let factor = CalibrationFactor(1.05)
    #expect(factor.scaledDistance(1000) == 1050)
    #expect(factor.scaledSpeed(4) == 4.2)
    let reading = factor.apply(to: PodReading(speedMps: 4, distanceM: 1000, powerW: 280))
    #expect(reading.speedMps == 4.2)
    #expect(reading.distanceM == 1050)
    #expect(reading.powerW == 280)
    let empty = factor.apply(to: PodReading(speedMps: nil, distanceM: nil, powerW: nil))
    #expect(empty == PodReading(speedMps: nil, distanceM: nil, powerW: nil))
}

@Test func thePodDistanceIntegratorUsesTheWiderRange() {
    #expect(PodDistanceIntegrator(calibration: 1.15).calibration == 1.15)
    #expect(PodDistanceIntegrator(calibration: 0.85).calibration == 0.85)
}
