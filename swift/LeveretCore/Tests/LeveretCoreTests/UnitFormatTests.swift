import LeveretCore
import Testing

@Test func distanceTextFollowsTheUnit() {
    #expect(DistanceUnitChoice.km.text(meters: 12_400) == "12.4 km")
    #expect(DistanceUnitChoice.mi.text(meters: 16_093.44) == "10.0 mi")
    #expect(DistanceUnitChoice.mi.text(meters: 16_093.44, digits: 2) == "10.00 mi")
    #expect(DistanceUnitChoice.km.number(km: 57.13) == "57.1")
    #expect(DistanceUnitChoice.mi.number(km: 57.13) == "35.5")
    #expect(DistanceUnitChoice.mi.number(km: 700, digits: 0) == "435")
}

@Test func paceTextFollowsTheUnit() {
    #expect(DistanceUnitChoice.km.paceText(secondsPerKm: 245) == "4:05 /km")
    // 245 s for each km is 394.3 s for each mile.
    #expect(DistanceUnitChoice.mi.paceText(secondsPerKm: 245) == "6:34 /mi")
}

@Test func theStepLengthKeepsTrackDistancesInMeters() {
    #expect(DistanceUnitChoice.km.stepLength(meters: 800) == "800 m")
    #expect(DistanceUnitChoice.mi.stepLength(meters: 800) == "800 m")
    #expect(DistanceUnitChoice.km.stepLength(meters: 2000) == "2 km")
    #expect(DistanceUnitChoice.km.stepLength(meters: 1500) == "1.5 km")
    #expect(DistanceUnitChoice.mi.stepLength(meters: 2000) == "1.2 mi")
    #expect(DistanceUnitChoice.mi.stepLength(meters: 3218.688) == "2 mi")
}

@Test func aTypedLimitBecomesKilometers() {
    #expect(DistanceUnitChoice.km.kilometers(from: 700) == 700)
    #expect(abs(DistanceUnitChoice.mi.kilometers(from: 400) - 643.7376) < 0.0001)
    #expect(abs(DistanceUnitChoice.mi.value(km: DistanceUnitChoice.mi.kilometers(from: 400)) - 400) < 0.0001)
}

@Test func theStructureLineFollowsTheUnit() {
    let steps = [
        PreparedStep(name: "Warm-up", kind: .warmUp, end: .distance(meters: 2000), target: .none),
        PreparedStep(name: "Steady", kind: .work, end: .distance(meters: 800), target: .none),
    ]
    #expect(WorkoutStripLayout.structureLine(steps) == "2 km warm-up, 800 m")
    #expect(WorkoutStripLayout.structureLine(steps, unit: .mi) == "1.2 mi warm-up, 800 m")
}
