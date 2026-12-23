import LeveretCore
import Testing

/// Runs the rule one time per second and returns the seconds with an alert.
private func alerts(
    _ seconds: Range<Int>, in rule: inout TargetAlerts, stepStart: Int = 0, blocked: Set<Int> = [],
    zone: (Int) -> TargetZoneStatus
) -> [Int: TargetAlert] {
    var played: [Int: TargetAlert] = [:]
    for second in seconds {
        let alert = rule.update(
            zone: zone(second), stepSeconds: Double(second - stepStart), at: Double(second), isBlocked: blocked.contains(second)
        )
        if let alert { played[second] = alert }
    }
    return played
}

@Test func anAlertNeedsTenSecondsOutsideTheTargetWithoutABreak() {
    var rule = TargetAlerts()
    #expect(alerts(0..<120, in: &rule) { (30..<40).contains($0) ? .over : .inTarget }.isEmpty)
    rule = TargetAlerts()
    #expect(alerts(0..<120, in: &rule) { (30...40).contains($0) ? .over : .inTarget } == [40: .over])
    rule = TargetAlerts()
    #expect(alerts(0..<120, in: &rule) { (30..<60).contains($0) && $0 % 9 != 0 ? .under : .inTarget }.isEmpty)
}

@Test func overAndUnderAreTwoAlertsWithTheirOwnCount() {
    var rule = TargetAlerts()
    #expect(alerts(0..<50, in: &rule) { $0 < 20 ? .inTarget : .under } == [30: .under])
    rule = TargetAlerts()
    #expect(alerts(0..<50, in: &rule) { $0 < 20 ? .inTarget : ($0 < 28 ? .over : .under) } == [38: .under])
}

@Test func theStartOfAStepDoesNotCount() {
    var rule = TargetAlerts()
    #expect(alerts(100..<150, in: &rule, stepStart: 100) { _ in .under } == [125: .under])
}

@Test func thereIsOneAlertPerSixtySecondsAtMost() {
    var rule = TargetAlerts()
    #expect(alerts(0..<200, in: &rule) { _ in .over } == [25: .over, 85: .over, 145: .over])
    rule = TargetAlerts()
    let back = alerts(0..<200, in: &rule) { (40..<45).contains($0) ? .inTarget : .over }
    #expect(back == [25: .over, 85: .over, 145: .over])
    rule = TargetAlerts()
    #expect(alerts(0..<200, in: &rule) { (80..<100).contains($0) ? .inTarget : ($0 < 40 || $0 >= 100 ? .over : .inTarget) }
        == [25: .over, 110: .over, 170: .over])
}

@Test func aStaleSensorAndAStepWithoutATargetGiveNoAlert() {
    var rule = TargetAlerts()
    #expect(alerts(0..<200, in: &rule) { _ in .none }.isEmpty)
    rule = TargetAlerts()
    #expect(alerts(0..<60, in: &rule) { $0 == 34 ? .none : ($0 < 30 ? .inTarget : .over) } == [45: .over])
    let target = PreparedStepTarget.power(minWatts: 200, maxWatts: 220)
    #expect(target.zone(of: nil) == .none && PreparedStepTarget.none.zone(of: 300) == .none)
}

@Test func aPauseStartsTheCountAgain() {
    var rule = TargetAlerts()
    #expect(alerts(0..<39, in: &rule) { $0 < 30 ? .inTarget : .over }.isEmpty)
    rule.interrupt()
    #expect(alerts(39..<60, in: &rule) { _ in .over } == [49: .over])
}

@Test func theAlertWaitsWhileAnotherHapticPlays() {
    var rule = TargetAlerts()
    #expect(alerts(0..<60, in: &rule, blocked: [25, 26]) { _ in .over } == [27: .over])
}
