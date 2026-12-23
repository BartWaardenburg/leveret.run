import LeveretCore
import Testing

private let heartRate = PreparedStepTarget.heartRate(minBeatsPerMinute: 140, maxBeatsPerMinute: 150)
private let pace = PreparedStepTarget.pace(minSecondsPerKilometer: 240, maxSecondsPerKilometer: 260)

@Test func eachTargetHasItsOwnMeasure() {
    #expect(PreparedStepTarget.power(minWatts: 280, maxWatts: 300).measure == .power)
    #expect(heartRate.measure == .heartRate)
    #expect(pace.measure == .pace)
    #expect(PreparedStepTarget.none.measure == nil)
}

@Test(arguments: [(139.0, TargetZoneStatus.under), (140, .inTarget), (150, .inTarget), (151, .over)])
func aHeartRateHasAZone(beats: Double, expected: TargetZoneStatus) {
    #expect(heartRate.zone(of: beats) == expected)
}

/// Fewer seconds per kilometer is faster, so it is over the target.
@Test(arguments: [(239.0, TargetZoneStatus.over), (240, .inTarget), (260, .inTarget), (261, .under)])
func aPaceHasAZone(seconds: Double, expected: TargetZoneStatus) {
    #expect(pace.zone(of: seconds) == expected)
}

@Test func aMissingReadingHasNoZoneAndNoPlaceOnTheBar() {
    for target in [heartRate, pace] {
        #expect(target.zone(of: nil) == .none && target.zone(of: .nan) == .none)
        #expect(target.lanePosition(of: nil) == nil)
    }
}

@Test func aPaceTargetWithItsBoundsInTheOtherOrderStillWorks() {
    let turned = PreparedStepTarget.pace(minSecondsPerKilometer: 260, maxSecondsPerKilometer: 240)
    #expect(turned.zone(of: 250) == .inTarget && turned.zone(of: 230) == .over)
}

@Test func moreEffortIsAtTheRightOfTheBar() {
    #expect(heartRate.lanePosition(of: 145) == 0.5)
    #expect(heartRate.lanePosition(of: 200) == 1)
    #expect(pace.lanePosition(of: 250) == 0.5)
    #expect(pace.lanePosition(of: 200) == 1)
    #expect(pace.lanePosition(of: 400) == 0)
}

@Test func anOldReadingDoesNotCount() {
    var sensor = SensorReading(limit: SensorReading.watchLimit)
    #expect(sensor.value(at: 0) == nil)
    sensor.add(148, at: 100)
    sensor.add(.nan, at: 110)
    #expect(sensor.value(at: 115) == 148)
    #expect(sensor.value(at: 115.1) == nil)
}
