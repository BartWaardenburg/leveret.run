import Foundation
import LeveretCore
import Testing

/// The origin of the made lines.
private let origin = GeoPoint(lat: 52, lon: 5)

/// The position `east` and `north` meters from the origin.
private func geo(_ east: Double, _ north: Double) -> GeoPoint {
    let degree = 6_371_000 * Double.pi / 180
    return GeoPoint(lat: origin.lat + north / degree, lon: origin.lon + east / (degree * cos(origin.lat * .pi / 180)))
}

private func makeLine(_ corners: [(Double, Double)], distanceM: Double? = nil) throws -> RouteLine {
    try #require(RouteLine(points: corners.map { geo($0.0, $0.1) }, distanceM: distanceM))
}

/// Runs a follower along made positions, one per second.
private struct Runner {
    var follower: RouteFollower
    var time = 1_000.0
    var alerts = 0
    /// `true` while another haptic plays, so the alert waits.
    var holdsAlerts = false
    private var last: (Double, Double)?

    init(_ line: RouteLine) { follower = RouteFollower(line: line) }

    var guidance: RouteGuidance { follower.guidance }

    mutating func stand(_ east: Double, _ north: Double, course: Double? = nil, accuracy: Double = 5, seconds: Double = 1) {
        time += seconds
        let point = geo(east, north)
        let fix = RouteFix(time: time, lat: point.lat, lon: point.lon, accuracyM: accuracy, courseDegrees: course)
        if follower.update(fix: fix, now: time) { play() }
        last = (east, north)
    }

    mutating func noFix(seconds: Int) {
        for _ in 0..<seconds {
            time += 1
            if follower.update(fix: nil, now: time) { play() }
        }
    }

    private mutating func play() {
        guard !holdsAlerts else { return }
        alerts += 1
        follower.alertPlayed(at: time)
    }

    /// Runs through `corners` at 3 m/s. `noise` moves each position a fixed pattern of meters.
    mutating func run(_ corners: [(Double, Double)], course: Bool = true, noise: Double = 0) {
        for (from, to) in zip(corners, corners.dropFirst()) {
            let length = hypot(to.0 - from.0, to.1 - from.1)
            let heading = atan2(to.0 - from.0, to.1 - from.1) * 180 / .pi
            let steps = max(Int(length / 3), 1)
            for step in 1...steps {
                let share = Double(step) / Double(steps)
                let wave = Double(step)
                stand(
                    from.0 + (to.0 - from.0) * share + noise * sin(wave * 1.7),
                    from.1 + (to.1 - from.1) * share + noise * cos(wave * 2.3),
                    course: course ? (heading + 360).truncatingRemainder(dividingBy: 360) : nil
                )
            }
        }
    }
}

private func near(_ value: Double, _ expected: Double, _ tolerance: Double) -> Bool { abs(value - expected) <= tolerance }

@Suite struct RouteLineTests {
    @Test func decodesThePolylineOfTheSharedVector() {
        let points = EncodedPolyline.decode("_p~iF~ps|U_ulLnnqC_mqNvxq`@")
        #expect(points == [
            GeoPoint(lat: 38.5, lon: -120.2), GeoPoint(lat: 40.7, lon: -120.95), GeoPoint(lat: 43.252, lon: -126.453),
        ])
    }

    @Test(arguments: ["", "_", "_p~iF", "_p~iF~ps|U_ulL", "not a line \u{1F3C3}", String(repeating: "~", count: 4000)])
    func aBrokenPolylineGivesNoLine(text: String) {
        #expect(EncodedPolyline.decode(text) == nil || RouteLine(encoded: text, distanceM: 1000) == nil)
    }

    @Test func aLineNeedsTwoDifferentPoints() {
        #expect(RouteLine(points: [origin, origin, origin]) == nil)
        #expect(RouteLine(points: [origin, GeoPoint(lat: .nan, lon: 5)]) == nil)
    }

    @Test func theLengthUsesTheDistanceOfTheRouteOnlyWhenItIsClose() throws {
        #expect(near(try makeLine([(0, 0), (1000, 0)], distanceM: 1040).lengthM, 1040, 0.5))
        #expect(near(try makeLine([(0, 0), (1000, 0)], distanceM: 9000).lengthM, 1000, 2))
        #expect(near(try makeLine([(0, 0), (1000, 0)], distanceM: -.infinity).lengthM, 1000, 2))
    }
}

@Suite struct RouteFollowerTests {
    @Test func aStraightTenKilometerLineGivesTheDistanceLeftWithinOnePercent() throws {
        var runner = Runner(try makeLine((0...100).map { (Double($0) * 100, 0) }))
        for stop in stride(from: 1000.0, through: 9000, by: 1000) {
            runner.run([(stop - 1000, 0), (stop, 0)], noise: 4)
            #expect(near(runner.guidance.distanceLeftM, 10_000 - stop, 100))
        }
        #expect(runner.guidance.status == .onRoute)
        #expect(near(runner.guidance.progress, 0.9, 0.01))
        #expect(runner.alerts == 0)
    }

    @Test(arguments: [true, false])
    func anOutAndBackStaysOnTheReturnLeg(course: Bool) throws {
        var runner = Runner(try makeLine([(0, 0), (0, 1000), (0, 0)]))
        runner.run([(0, 0), (0, 600)], course: course, noise: 3)
        #expect(near(runner.guidance.distanceLeftM, 1400, 20))
        runner.run([(0, 600), (0, 1000), (0, 600)], course: course, noise: 3)
        #expect(near(runner.guidance.distanceLeftM, 600, 20))
        runner.run([(0, 600), (0, 0)], course: course)
        #expect(runner.guidance.status == .finished)
        #expect(runner.alerts == 0)
    }

    @Test func aTurnBeforeTheEndOfAnOutAndBackMovesToTheReturnLeg() throws {
        var runner = Runner(try makeLine([(0, 0), (0, 2000), (0, 0)]))
        runner.run([(0, 0), (0, 1200), (0, 900)], noise: 2)
        #expect(near(runner.guidance.distanceLeftM, 900, 25))
    }

    @Test func aLoopStartsAtTheStartAndEndsAtTheFinish() throws {
        let corners = [(0.0, 0.0), (800, 0), (800, 800), (0, 800), (0, 0)]
        var runner = Runner(try makeLine(corners))
        runner.stand(0, 4)
        #expect(near(runner.guidance.distanceLeftM, 3200, 20))
        #expect(runner.guidance.status == .onRoute)
        runner.run(corners.dropLast(), noise: 4)
        #expect(near(runner.guidance.distanceLeftM, 800, 20))
        runner.run([(0, 800), (0, 10)])
        #expect(runner.guidance.status == .finished)
        #expect(runner.guidance.distanceLeftM == 0)
    }

    @Test func aFigureEightKeepsItsLoopAtTheCrossing() throws {
        let corners = [(0.0, 0.0), (600, 600), (600, 0), (0, 600), (0, 0)]
        let length = 600 * 2.0.squareRoot() * 2 + 1200
        var runner = Runner(try makeLine(corners))
        runner.run([(0, 0), (300, 300), (330, 330)], noise: 3)
        #expect(near(runner.guidance.distanceLeftM, length - 467, 20))
        runner.run([(330, 330), (600, 600), (600, 0), (300, 300), (270, 330)], noise: 3)
        #expect(near(runner.guidance.distanceLeftM, 600 + 382, 20))
        #expect(runner.alerts == 0)
    }

    @Test func aStartInTheMiddleOfAnOpenRouteTakesThatPlace() throws {
        var runner = Runner(try makeLine([(0, 0), (5000, 0)]))
        runner.run([(3000, 5), (3300, 5)])
        #expect(runner.guidance.status == .onRoute)
        #expect(near(runner.guidance.distanceLeftM, 1700, 20))
    }

    @Test func aStartInTheMiddleOfALoopGivesTheFullLoop() throws {
        var runner = Runner(try makeLine([(0, 0), (800, 0), (800, 800), (0, 800), (0, 0)]))
        runner.stand(800, 400)
        #expect(near(runner.guidance.distanceLeftM, 3200, 20))
        runner.run([(800, 400), (800, 800), (0, 800), (0, 0), (400, 0)])
        #expect(near(runner.guidance.distanceLeftM, 800, 20))
        #expect(runner.guidance.status == .onRoute)
        runner.run([(400, 0), (800, 0), (800, 390)])
        #expect(runner.guidance.status == .finished)
    }

    @Test func offRouteNeedsTenSamplesAboveThirtyMeters() throws {
        var runner = Runner(try makeLine([(0, 0), (5000, 0)]))
        runner.run([(0, 0), (900, 0)])
        for index in 0..<9 { runner.stand(903 + Double(index), 31) }
        #expect(runner.guidance.status == .onRoute)
        runner.stand(915, 29)
        for index in 0..<9 { runner.stand(916 + Double(index), 31) }
        #expect(runner.guidance.status == .onRoute)
        #expect(runner.alerts == 0)
        runner.stand(926, 35)
        #expect(runner.guidance.status == .offRoute)
        #expect(near(runner.guidance.offRouteM, 35, 1))
        #expect(runner.alerts == 1)
        let nearest = try #require(runner.guidance.nearest)
        let position = try #require(runner.guidance.position)
        #expect(near(hypot(nearest.x - position.x, nearest.y - position.y), 35, 1))
    }

    @Test func backOnRouteNeedsThreeSamplesBelowTwentyFiveMeters() throws {
        var runner = Runner(try makeLine([(0, 0), (5000, 0)]))
        runner.run([(0, 0), (900, 0)])
        for _ in 0..<12 { runner.stand(900, 60) }
        #expect(runner.guidance.status == .offRoute)
        for _ in 0..<5 { runner.stand(903, 26) }
        runner.stand(903, 20)
        runner.stand(904, 20)
        #expect(runner.guidance.status == .offRoute)
        runner.stand(905, 25.5)
        runner.stand(906, 20)
        runner.stand(907, 20)
        #expect(runner.guidance.status == .offRoute)
        runner.stand(908, 20)
        #expect(runner.guidance.status == .onRoute)
        #expect(near(runner.guidance.distanceLeftM, 4092, 5))
    }

    @Test func theAlertComesAtMostOneTimePerMinute() throws {
        var runner = Runner(try makeLine([(0, 0), (5000, 0)]))
        runner.run([(0, 0), (300, 0)])
        for _ in 0..<2 {
            for _ in 0..<12 { runner.stand(300, 50) }
            for _ in 0..<4 { runner.stand(300, 5) }
        }
        #expect(runner.alerts == 1)
        for _ in 0..<60 { runner.stand(300, 5) }
        for _ in 0..<12 { runner.stand(300, 50) }
        #expect(runner.alerts == 2)
    }

    @Test func theMinuteBetweenTwoAlertsStartsWhenTheHapticPlays() throws {
        var runner = Runner(try makeLine([(0, 0), (5000, 0)]))
        runner.run([(0, 0), (300, 0)])
        runner.holdsAlerts = true
        for _ in 0..<20 { runner.stand(300, 50) }
        #expect(runner.alerts == 0)
        runner.holdsAlerts = false
        runner.stand(300, 50)
        #expect(runner.alerts == 1)
        // The next alert is due 55 s after the haptic, which is 65 s after the first request.
        for _ in 0..<45 { runner.stand(300, 5) }
        for _ in 0..<12 { runner.stand(300, 50) }
        #expect(runner.alerts == 1)
        for _ in 0..<6 { runner.stand(300, 5) }
        for _ in 0..<12 { runner.stand(300, 50) }
        #expect(runner.alerts == 2)
    }

    @Test func anAlertThatWaitsEndsWithTheReturnToTheRoute() throws {
        var runner = Runner(try makeLine([(0, 0), (5000, 0)]))
        runner.run([(0, 0), (300, 0)])
        runner.holdsAlerts = true
        for _ in 0..<12 { runner.stand(300, 50) }
        for _ in 0..<6 { runner.stand(300, 5) }
        runner.holdsAlerts = false
        runner.stand(300, 5)
        #expect(runner.alerts == 0)
    }

    /// A run beside a wide road: 40 m from the line with fixes of 45 m, so the live run never was off the route.
    @Test func theReplayOfAPoorFixGivesNoOffRouteState() throws {
        let line = try makeLine([(0, 0), (5000, 0)])
        func positions(accuracyM: Double?, side: Double) -> [RunPosition] {
            (0..<200).map { RunPosition(elapsedSec: Double($0), point: geo(Double($0) * 3, $0 < 100 ? 0 : side), accuracyM: accuracyM) }
        }
        for accuracyM in [45, nil] as [Double?] {
            var follower = RouteFollower(line: line)
            follower.replay(positions(accuracyM: accuracyM, side: 40))
            #expect(follower.guidance.status == .onRoute)
        }
        var follower = RouteFollower(line: line)
        follower.replay(positions(accuracyM: 5, side: 40))
        #expect(follower.guidance.status == .offRoute)
        // The haptic played before the interruption, or the runner sees the state on the page.
        #expect(follower.update(fix: nil, now: 5000) == false)
        // An old journal still gives the place.
        var old = RouteFollower(line: line)
        old.replay(positions(accuracyM: nil, side: 8))
        #expect(near(old.guidance.distanceLeftM, 4403, 15))
    }

    @Test func oneBadFixNearTheFinishDoesNotEndTheRoute() throws {
        var runner = Runner(try makeLine([(0, 0), (5000, 0)]))
        runner.run([(4000, 0), (4900, 0)])
        runner.stand(4972, 0, accuracy: 45)
        #expect(runner.guidance.status == .onRoute)
        // The follower takes the way back for a GPS jump, so it needs some fixes.
        for _ in 0..<5 { runner.stand(4909, 0) }
        #expect(near(runner.guidance.distanceLeftM, 91, 5))
        runner.run([(4909, 0), (4990, 0)])
        #expect(runner.guidance.status == .finished)
    }

    @Test func goodFixesBeforeTheFinishOpenTheRouteAgain() throws {
        var runner = Runner(try makeLine([(0, 0), (5000, 0)]))
        runner.run([(4000, 0), (4900, 0)])
        for _ in 0..<6 { runner.stand(4975, 0) }
        #expect(runner.guidance.status == .finished)
        runner.run([(4880, 0), (4920, 0)])
        #expect(runner.guidance.status == .onRoute)
        #expect(near(runner.guidance.distanceLeftM, 80, 5))
    }

    @Test func aCoolDownAfterTheFinishKeepsTheRouteFinished() throws {
        var straight = Runner(try makeLine([(0, 0), (5000, 0)]))
        straight.run([(4000, 0), (5000, 0), (5200, 0), (4700, 0)], noise: 2)
        #expect(straight.guidance.status == .finished)
        var outAndBack = Runner(try makeLine([(0, 0), (0, 600), (0, 0)]))
        outAndBack.run([(0, 0), (0, 600), (0, 0), (0, 400)], noise: 2)
        #expect(outAndBack.guidance.status == .finished)
        let corners = [(0.0, 0.0), (800, 0), (800, 800), (0, 800), (0, 0)]
        var loop = Runner(try makeLine(corners))
        loop.run(corners + [(500, 0)], noise: 2)
        #expect(loop.guidance.status == .finished)
        #expect(straight.alerts + outAndBack.alerts + loop.alerts == 0)
    }

    @Test func theFirstGoodFixAfterAPauseFindsAPlaceFarAhead() throws {
        var runner = Runner(try makeLine([(0, 0), (5000, 0)]))
        runner.run([(0, 0), (100, 0)])
        runner.time += 1200
        runner.follower.resume()
        runner.stand(950, 27)
        #expect(near(runner.guidance.distanceLeftM, 4050, 5))
        #expect(runner.guidance.status == .onRoute)
    }

    @Test func aPauseOnAnOutAndBackKeepsTheLeg() throws {
        // The way back is 6 m beside the way out, so the noise of one fix can be nearer to the wrong leg.
        var runner = Runner(try makeLine([(0, 0), (0, 1000), (6, 1000), (6, 0)]))
        runner.run([(0, 0), (0, 700)])
        runner.time += 300
        runner.follower.resume()
        runner.stand(6, 703)
        #expect(near(runner.guidance.distanceLeftM, 1303, 15))
    }

    /// The runner takes a shortcut to a place `side` meters beside the line, 850 m ahead.
    @Test(arguments: [20.0, 24.9, 25.1, 27, 29.9, 30.1, 33])
    func eachDistanceGivesAPlaceOrAnOffRouteStateWithinTwelveSamples(side: Double) throws {
        var runner = Runner(try makeLine([(0, 0), (5000, 0)]))
        runner.run([(0, 0), (100, 0)])
        for second in 0..<14 { runner.stand(950 + Double(second), side) }
        if side <= 30 {
            #expect(runner.guidance.status == .onRoute)
            #expect(near(runner.guidance.distanceLeftM, 4040, 15))
        } else {
            #expect(runner.guidance.status == .offRoute)
        }
    }

    @Test func theFirstReturnNeedsThreeSamplesBelowTwentyFiveMeters() throws {
        var runner = Runner(try makeLine([(0, 0), (5000, 0)]))
        for _ in 0..<10 { runner.stand(300, 40) }
        #expect(runner.guidance.status == .offRoute)
        for _ in 0..<4 { runner.stand(300, 28) }
        #expect(runner.guidance.status == .offRoute)
        runner.stand(300, 20)
        runner.stand(300, 20)
        #expect(runner.guidance.status == .offRoute)
        runner.stand(300, 20)
        #expect(runner.guidance.status == .onRoute)
        #expect(near(runner.guidance.distanceLeftM, 4700, 5))
    }

    @Test func aShortGpsJumpChangesNothing() throws {
        var runner = Runner(try makeLine([(0, 0), (5000, 0)]))
        runner.run([(0, 0), (900, 0)])
        let before = runner.guidance
        runner.stand(1700, 400)
        runner.stand(1705, 410)
        #expect(runner.guidance == before)
        runner.stand(909, 0)
        #expect(near(runner.guidance.distanceLeftM, 4091, 5))
        #expect(runner.alerts == 0)
    }

    @Test func aPauseKeepsThePlaceAndAnOffRouteCountStartsAgain() throws {
        var runner = Runner(try makeLine([(0, 0), (0, 1000), (0, 0)]))
        runner.run([(0, 0), (0, 900)])
        for _ in 0..<9 { runner.stand(40, 900) }
        runner.time += 1200
        runner.follower.resume()
        runner.stand(40, 902)
        #expect(runner.guidance.status == .onRoute)
        runner.stand(0, 905)
        runner.stand(0, 908, course: 0)
        #expect(near(runner.guidance.distanceLeftM, 1092, 10))
    }

    @Test func noFixForTenSecondsIsALostSignalAndKeepsThePlace() throws {
        var runner = Runner(try makeLine([(0, 0), (5000, 0)]))
        #expect(runner.guidance.status == .waiting)
        #expect(runner.guidance.position == nil)
        runner.run([(0, 0), (300, 0)])
        runner.noFix(seconds: 9)
        #expect(runner.guidance.hasSignal)
        runner.noFix(seconds: 1)
        #expect(!runner.guidance.hasSignal)
        #expect(near(runner.guidance.distanceLeftM, 4700, 5))
        #expect(runner.guidance.position != nil)
        runner.run([(400, 0), (460, 0)])
        #expect(runner.guidance.hasSignal)
        #expect(near(runner.guidance.distanceLeftM, 4540, 5))
        #expect(runner.alerts == 0)
    }

    @Test func aFixOfAPoorAccuracyNeverStartsAnAlert() throws {
        var runner = Runner(try makeLine([(0, 0), (5000, 0)]))
        runner.run([(0, 0), (300, 0)])
        for _ in 0..<30 { runner.stand(300, 38, accuracy: 45) }
        #expect(runner.guidance.status == .onRoute)
    }

    @Test func aWalkToTheStartIsOffRouteWithoutAnAlert() throws {
        var runner = Runner(try makeLine([(0, 0), (5000, 0)]))
        runner.run([(-300, 0), (-200, 0)])
        #expect(runner.guidance.status == .offRoute)
        #expect(near(runner.guidance.offRouteM, 200, 3))
        #expect(runner.alerts == 0)
        runner.run([(-200, 0), (60, 0)])
        #expect(runner.guidance.status == .onRoute)
        #expect(near(runner.guidance.distanceLeftM, 4940, 5))
    }

    @Test func aShortcutMovesToTheNewPlace() throws {
        var runner = Runner(try makeLine([(0, 0), (1000, 0), (1000, 200), (0, 200)]))
        runner.run([(0, 0), (500, 0), (500, 200), (200, 200)])
        #expect(runner.guidance.status == .onRoute)
        #expect(near(runner.guidance.distanceLeftM, 200, 10))
    }

    @Test func brokenFixesAreIgnored() throws {
        var runner = Runner(try makeLine([(0, 0), (5000, 0)]))
        runner.run([(0, 0), (300, 0)])
        let before = runner.guidance
        for value in [Double.nan, .infinity, 1e300] {
            let fix = RouteFix(time: runner.time + 1, lat: value, lon: value, accuracyM: value, courseDegrees: value)
            _ = runner.follower.update(fix: fix, now: runner.time + 1)
        }
        #expect(runner.guidance == before)
    }

    /// GPS noise with a slow drift, as under trees: 12 m of drift and 6 m of noise.
    @Test func gpsNoiseOnTheRouteGivesNoAlert() throws {
        var generator = SplitMix(state: 7)
        var runner = Runner(try makeLine((0...200).map { (Double($0) * 50, 60 * sin(Double($0) / 6)) }))
        for second in 0..<3000 {
            let x = Double(second) * 3
            let drift = 12 * sin(Double(second) / 40)
            runner.stand(x + generator.normal() * 6, 60 * sin(x / 300) + drift + generator.normal() * 6, accuracy: 12)
        }
        #expect(runner.alerts == 0)
        #expect(near(runner.guidance.progress, 0.9, 0.02))
    }

    /// The first fix after a pause and the start in the middle of a loop search the full line on the main actor.
    @Test func theFullSearchOnTheLongestLineIsFast() throws {
        let corners = (0..<4999).map { index -> (Double, Double) in
            let angle = Double(index) / 4999 * 2 * .pi
            return (3000 * sin(angle), 3000 * cos(angle))
        }
        let line = try makeLine(corners + [corners[0]])
        var micros: [Double] = []
        let clock = ContinuousClock()
        for sample in 0..<100 {
            let start = corners[(sample * 37 + 500) % 4500]
            let point = geo(start.0, start.1)
            var follower = RouteFollower(line: line)
            let fix = RouteFix(time: 1, lat: point.lat, lon: point.lon, accuracyM: 5, courseDegrees: 90)
            let duration = clock.measure { _ = follower.update(fix: fix, now: 1) }
            #expect(follower.guidance.status == .onRoute)
            micros.append(Double(duration.components.attoseconds) / 1e12)
        }
        micros.sort()
        print("route start, 5000 points: n=\(micros.count) p50=\(micros[50]) us p95=\(micros[95]) us max=\(micros[99]) us")
        #expect(micros[50] < 100_000)
    }

    /// Prints the time of one step. The limit is far above the measured time, so a slow test machine passes.
    @Test func oneStepOnALineOf1500PointsIsFast() throws {
        let corners = (0..<1500).map { (Double($0) * 14, 80 * sin(Double($0) / 9)) }
        let line = try makeLine(corners)
        for (name, offset) in [("on route", 0.0), ("off route", 90.0)] {
            var follower = RouteFollower(line: line)
            var micros: [Double] = []
            let clock = ContinuousClock()
            for second in 0..<6000 {
                let x = Double(second) * 3
                let point = geo(x, 80 * sin(x / 126) + (second > 30 ? offset : 0))
                let time = Double(second)
                let fix = RouteFix(time: time, lat: point.lat, lon: point.lon, accuracyM: 5, courseDegrees: 90)
                let duration = clock.measure { _ = follower.update(fix: fix, now: time) }
                micros.append(Double(duration.components.attoseconds) / 1e12)
            }
            micros.sort()
            let at = { (share: Double) in micros[Int(Double(micros.count - 1) * share)] }
            print("route step, \(name): n=\(micros.count) p50=\(at(0.5)) us p95=\(at(0.95)) us max=\(at(1)) us")
            #expect(at(0.5) < 20_000)
        }
    }
}

@Suite struct RouteMapTransformTests {
    @Test func theCourseIsUpAndThePositionStaysAtItsAnchor() {
        let transform = RouteMapTransform(
            center: RoutePoint(x: 100, y: 50), headingDegrees: 90, metersPerPoint: 2, anchor: RoutePoint(x: 80, y: 120)
        )
        #expect(transform.apply(RoutePoint(x: 100, y: 50)) == RoutePoint(x: 80, y: 120))
        let ahead = transform.apply(RoutePoint(x: 120, y: 50))
        #expect(near(ahead.x, 80, 0.001) && near(ahead.y, 110, 0.001))
        let left = transform.apply(RoutePoint(x: 100, y: 70))
        #expect(near(left.x, 70, 0.001) && near(left.y, 120, 0.001))
    }

    @Test func theWholeRouteFitsNorthUp() throws {
        let line = try makeLine([(0, 0), (4000, 0), (4000, 1000)])
        let transform = RouteMapTransform.fitting(line, minX: 10, minY: 60, width: 140, height: 80)
        for point in line.points.map(transform.apply) {
            #expect((9.9...150.1).contains(point.x) && (59.9...140.1).contains(point.y))
        }
        let first = transform.apply(line.points[0]), last = transform.apply(line.points[2])
        #expect(first.y > last.y && first.x < last.x)
    }
}

private struct SplitMix {
    var state: UInt64

    mutating func next() -> Double {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return Double((z ^ (z >> 31)) >> 11) / Double(1 << 53)
    }

    mutating func normal() -> Double {
        (-2 * log(max(next(), 1e-12))).squareRoot() * cos(2 * .pi * next())
    }
}
