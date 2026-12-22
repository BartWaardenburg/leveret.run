import Foundation
import LeveretCore
import Testing

@Suite struct WatchPlanDayTests {
    @Test func theDateOfTheRunGivesTheLabel() {
        #expect(WatchPlanDay.label(date: "2026-12-23", today: "2026-12-23") == "Today")
        #expect(WatchPlanDay.label(date: "2026-12-24", today: "2026-12-23") == "Tomorrow")
        #expect(WatchPlanDay.label(date: "2026-12-22", today: "2026-12-23") == "Yesterday")
        #expect(WatchPlanDay.label(date: "2026-12-27", today: "2026-12-23") == "Sun 27 Dec")
        #expect(WatchPlanDay.label(date: "2027-01-01", today: "2026-12-23") == "Fri 1 Jan")
        #expect(WatchPlanDay.label(date: "soon", today: "2026-12-23") == nil)
    }

    @Test func aWatchWithoutAConnectionMovesTheRunsAtMidnight() throws {
        let zone = try #require(TimeZone(identifier: "Europe/Amsterdam"))
        let dates = ["2026-12-23", "2026-12-24", "2026-12-27"]
        let evening = Date(timeIntervalSince1970: 1_798_066_740) // 2026-12-23 23:59 in Amsterdam
        let before = IsoDay.string(from: evening, timeZone: zone)
        let after = IsoDay.string(from: evening.addingTimeInterval(120), timeZone: zone)
        #expect(before == "2026-12-23" && after == "2026-12-24")
        #expect(WatchPlanDay.order(dates: dates, today: before) == [0, 1, 2])
        #expect(WatchPlanDay.next(dates: dates, today: before) == 0)
        #expect(WatchPlanDay.order(dates: dates, today: after) == [1, 2, 0])
        #expect(WatchPlanDay.next(dates: dates, today: after) == 1)
        #expect(WatchPlanDay.next(dates: ["2026-12-23"], today: after) == nil)
    }
}

@Suite struct WatchNumberTests {
    @Test func aServerValueNeverTraps() {
        #expect(WatchNumber.whole(281.6) == 282)
        #expect(WatchNumber.whole(-0.4) == 0)
        for value in [Double.nan, .infinity, -.infinity, 1e300, -1e300, 9e18, 3e9] {
            #expect(WatchNumber.whole(value) == nil)
            #expect(WatchNumber.text(value) == "--")
        }
        #expect(WatchNumber.text(nil) == "--")
        #expect(WatchNumber.text(300) == "300")
    }

    @Test func aStepWithBrokenNumbersStillRecords() throws {
        let broken = [
            PreparedStep(name: "A", kind: .warmUp, end: .time(seconds: -5), target: .power(minWatts: 1e300, maxWatts: -1e300)),
            PreparedStep(name: "B", kind: .work, end: .distance(meters: 1e300), target: .pace(minSecondsPerKilometer: .infinity, maxSecondsPerKilometer: 200)),
            PreparedStep(name: "C", kind: .work, end: .time(seconds: .nan), target: .heartRate(minBeatsPerMinute: 120, maxBeatsPerMinute: 150)),
        ]
        let steps = broken.map(\.bounded)
        #expect(steps[0].end == .time(seconds: 0))
        #expect(steps[0].target == .none)
        #expect(steps[1].end == .distance(meters: PreparedStep.maximumMeters))
        #expect(steps[1].target == .none)
        #expect(steps[2].end == .button)
        #expect(steps[2].target == broken[2].target)
        let good = PreparedStep(name: "Rep", kind: .work, end: .time(seconds: 180), target: .power(minWatts: 294, maxWatts: 311))
        #expect(good.bounded == good)
        var recorder = WatchRunRecorder(
            identity: WatchRunIdentity(runId: "r", preparedRunId: nil, family: nil, powerSource: .watch, device: "Watch", startedAt: 0),
            steps: steps
        )
        for second in 0..<10 { recorder.record(WatchRunSample(elapsedSec: Double(second), distanceM: Double(second) * 3)) }
        #expect(try recorder.finish().recording.samples.elapsedSec.count == 10)
    }
}

@Suite struct WatchAccountRuleTests {
    private func settings(seq: Int, cp: Double?, smoothing: Double = 10, autoPause: Bool = true) -> WatchAccountSettings {
        WatchAccountSettings(
            changeSeq: seq, distanceUnit: .km, powerDisplay: "watts", powerSmoothingSec: smoothing, autoPauseEasy: autoPause, cpWatts: cp
        )
    }

    @Test func aNewCriticalPowerWithAnEqualSequenceArrives() throws {
        var state = WatchAppliedSettings(account: settings(seq: 4, cp: 281), generatedAtMs: 100)
        var run = WatchRunSettings.standard
        run.powerSmoothing = .thirtySeconds
        let nextChange = state.apply(settings(seq: 4, cp: 283), generatedAtMs: 200, to: run)
        let next = try #require(nextChange)
        #expect(state.account?.cpWatts == 283)
        // The runner changed the window on the watch after the last context. The same sequence keeps that choice.
        #expect(next.powerSmoothing == .thirtySeconds)
        #expect(state.apply(settings(seq: 4, cp: 283), generatedAtMs: 300, to: run) == nil)
    }

    @Test func anOlderContextIsRefused() {
        var state = WatchAppliedSettings(account: settings(seq: 4, cp: 283), generatedAtMs: 200)
        #expect(state.apply(settings(seq: 3, cp: 281), generatedAtMs: 300, to: .standard) == nil)
        #expect(state.apply(settings(seq: 4, cp: 281), generatedAtMs: 100, to: .standard) == nil)
        #expect(state.account?.cpWatts == 283)
    }

    @Test func aHigherSequenceSetsTheRunSettings() throws {
        var state = WatchAppliedSettings()
        let firstChange = state.apply(settings(seq: 4, cp: nil, smoothing: 3, autoPause: false), generatedAtMs: 1, to: .standard)
        let first = try #require(firstChange)
        #expect(first.powerSmoothing == .threeSeconds)
        #expect(first.autoPause == .off)
        let oddChange = state.apply(settings(seq: 5, cp: nil, smoothing: 1e300), generatedAtMs: 2, to: first)
        let odd = try #require(oddChange)
        #expect(odd.powerSmoothing == .threeSeconds)
        #expect(odd.autoPause == .easyRuns)
    }

    @Test func anotherAccountOrASignOutRemovesThePlanOneTime() {
        var phone = WatchPhoneAccount()
        #expect(phone.receive(contextAccount: "a", owner: "a") == .apply)
        #expect(!phone.hidesPlan)
        #expect(phone.receive(contextAccount: "b", owner: "a") == .removePlan)
        #expect(phone.hidesPlan)
        #expect(phone.receive(contextAccount: "b", owner: "a") == .ignore)
        #expect(phone.hidesPlan)
        #expect(phone.receive(contextAccount: "a", owner: "a") == .apply)
        #expect(!phone.hidesPlan)
        #expect(phone.receive(contextAccount: "", owner: "a") == .removePlan)
    }

    @Test func aSignOutAndThenAnotherAccountAreTwoChanges() {
        var phone = WatchPhoneAccount()
        #expect(phone.receive(contextAccount: "a", owner: "a") == .apply)
        #expect(phone.receive(contextAccount: "", owner: "a") == .removePlan)
        #expect(phone.presence == .signedOut)
        #expect(phone.receive(contextAccount: "b", owner: "a") == .removePlan)
        #expect(phone.presence == .other)
    }

    @Test func aRenewalOfTheCredentialKeepsTheAccountOfThePhone() {
        var phone = WatchPhoneAccount()
        #expect(phone.receive(contextAccount: "a", owner: "a") == .apply)
        phone.link(owner: "a")
        #expect(phone.receive(contextAccount: "b", owner: "a") == .removePlan)
        // A credential for A that arrives after the context of B does not show the plan of A.
        phone.link(owner: "a")
        #expect(phone.hidesPlan)
        #expect(phone.receive(contextAccount: "a", owner: "a") == .apply)
    }

    @Test func aCredentialLinksTheAccountBeforeTheFirstContext() {
        var phone = WatchPhoneAccount()
        phone.link(owner: "a")
        #expect(!phone.hidesPlan)
        #expect(phone.receive(contextAccount: "b", owner: "a") == .removePlan)
        phone.link(owner: "b")
        #expect(!phone.hidesPlan)
    }

    @Test func aWatchThatPairedWithACodeKeepsItsPlan() {
        var phone = WatchPhoneAccount()
        #expect(phone.receive(contextAccount: "b", owner: "a") == .ignore)
        #expect(!phone.hidesPlan)
        #expect(phone.receive(contextAccount: "a", owner: nil) == .ignore)
    }
}

@Suite struct WatchPlanOrderTests {
    @Test func anAnswerOlderThanTheContextIsRefused() {
        var order = WatchPlanOrder()
        let request = order.startRequest()
        #expect(order.acceptContext(contextMs: 500, serverMs: 200) == true)
        #expect(order.acceptAnswer(request: request, serverMs: 100, nowMs: 900) == false)
        #expect(order.acceptedAtMs == 500)
        // The time of the server decides, not the start of the request.
        #expect(order.acceptAnswer(request: request, serverMs: 300, nowMs: 901) == true)
        #expect(order.acceptContext(contextMs: 9_999, serverMs: 250) == false)
        #expect(order.acceptContext(contextMs: 9_999, serverMs: 300) == false)
        #expect(order.acceptContext(contextMs: 10_000, serverMs: 301) == true)
    }

    @Test func withoutATimeOfTheServerTheStartOfTheRequestDecides() {
        var order = WatchPlanOrder()
        let early = order.startRequest()
        #expect(order.acceptContext(contextMs: 500, serverMs: nil) == true)
        #expect(order.acceptAnswer(request: early, serverMs: nil, nowMs: 900) == false)
        #expect(order.acceptAnswer(request: early, serverMs: 100, nowMs: 900) == false)
        let late = order.startRequest()
        #expect(order.acceptAnswer(request: late, serverMs: nil, nowMs: 901) == true)
        #expect(order.acceptContext(contextMs: 901, serverMs: nil) == false)
        #expect(order.acceptContext(contextMs: 902, serverMs: nil) == true)
    }

    @Test func twoAnswersKeepTheLaterRequest() {
        var order = WatchPlanOrder()
        let first = order.startRequest(), second = order.startRequest()
        #expect(order.acceptAnswer(request: second, serverMs: nil, nowMs: 10) == true)
        #expect(order.acceptAnswer(request: first, serverMs: nil, nowMs: 11) == false)
    }

    @Test func theFileOfAnInstalledBuildReads() throws {
        var order = try JSONDecoder().decode(WatchPlanOrder.self, from: Data(#"{"generatedAtMs":500}"#.utf8))
        #expect(order.acceptedAtMs == 500)
        #expect(order.acceptContext(contextMs: 500, serverMs: 900) == false)
        #expect(order.acceptContext(contextMs: 501, serverMs: 900) == true)
        let copy = try JSONDecoder().decode(WatchPlanOrder.self, from: JSONEncoder().encode(order))
        #expect(copy.acceptedAtMs == 501)
    }
}

/// A record that does not decode must not show the plan of an account that left the phone.
@Test(arguments: [#"{"hidesPlan":true}"#, #"{"linked":"a","hidesPlan":true}"#, #"{"linked":"a","presence":"new"}"#, "{", "[]"])
func anOldOrDamagedPhoneAccountKeepsThePlanHidden(text: String) {
    var account = WatchPhoneAccount(stored: Data(text.utf8))
    account.link(owner: "a")
    #expect(account.hidesPlan)
    var other = account
    #expect(other.receive(contextAccount: "b", owner: "a") == .removePlan)
    #expect(other.presence == .other)
    #expect(account.receive(contextAccount: "a", owner: "a") == .apply)
    #expect(account.hidesPlan == false)
}

@Test func aStoredPhoneAccountKeepsItsState() throws {
    #expect(WatchPhoneAccount(stored: nil).hidesPlan == false)
    #expect(WatchPhoneAccount(stored: Data(#"{"linked":"a","hidesPlan":false}"#.utf8)).hidesPlan == false)
    var account = WatchPhoneAccount()
    _ = account.receive(contextAccount: "a", owner: "a")
    _ = account.receive(contextAccount: "b", owner: "a")
    #expect(try WatchPhoneAccount(stored: JSONEncoder().encode(account)) == account)
}
