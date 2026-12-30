import Foundation
import Testing
@testable import LeveretCore

/// The meters in one degree of latitude on the sphere of `RoutePolyline`.
private let metersPerDegree = 6_371_000.0 * .pi / 180

/// A point `meters` north of 52 degrees.
private func north(_ meters: Double) -> GeoPoint { GeoPoint(lat: 52 + meters / metersPerDegree, lon: 5) }

private func seconds(_ count: Int) -> [Double] { (0..<count).map(Double.init) }

@Suite struct RouteLensTests {
    private let light = DesignTokens.Map.light
    private let dark = DesignTokens.Map.dark

    // MARK: Power

    @Test func powerUsesTheZoneBoundariesOfTheCriticalPower() throws {
        // Each level lasts longer than the window of the mean, so the middle of a level has the level itself.
        let levels = [0.5, 0.75, 0.89, 0.95, 1.05, 1.2].map { $0 * 300 }
        let track = RouteTrack(elapsedSec: seconds(180), powerW: levels.flatMap { Array(repeating: $0, count: 30) })
        let bands = try #require(RouteLensBands.power(track, cpWatts: 300, zoneBoundariesPct: [75, 90, 100, 110]))
        #expect(levels.indices.map { bands.bands[$0 * 30 + 15] } == [0, 1, 1, 2, 3, 4])
        #expect(bands.measure == .percentOfCp)
        #expect(bands.steps(in: light, unit: .km).map(\.name) == ["Under 75", "75 to 90", "90 to 100", "100 to 110", "Over 110"])
        #expect(bands.colours(in: light)[15] == light.powerRamp[0])
        #expect(bands.colours(in: dark)[165] == dark.powerRamp[4])
    }

    @Test(arguments: [
        (nil, [75, 90, 100, 110]), (0, [75, 90, 100, 110]), (300, [75, 90, 100]), (300, [90, 75, 100, 110]), (300, []),
    ] as [(Double?, [Double])])
    func powerWithoutUsableZonesUsesTheFifthsOfTheRun(cp: Double?, boundaries: [Double]) throws {
        let track = RouteTrack(elapsedSec: seconds(5).map { $0 * 60 }, powerW: [100, 200, 300, 400, 500])
        let bands = try #require(RouteLensBands.power(track, cpWatts: cp, zoneBoundariesPct: boundaries))
        #expect(bands.measure == .watts)
        #expect(bands.bands == [0, 1, 2, 3, 4])
        #expect(bands.breaks == [200, 300, 400, 500])
    }

    // MARK: Pace and heart rate

    @Test func paceGoesFromSlowToFastAndAStopHasNoPace() throws {
        let track = RouteTrack(elapsedSec: seconds(6).map { $0 * 60 }, speedMps: [2, 2.5, 0.2, 3, 4, 5])
        let bands = try #require(RouteLensBands.pace(track))
        #expect(bands.bands == [0, 1, nil, 2, 3, 4])
        #expect(bands.breakTexts(unit: .km) == ["6:40", "5:33", "4:10", "3:20"])
        #expect(bands.breakTexts(unit: .mi)[0] == "10:44")
        #expect(bands.steps(in: light, unit: .km).map(\.name).first == "Slower than 6:40")
        #expect(bands.colours(in: light)[2] == light.easy)
        #expect(bands.tones == [.run, .run, .easy, .run, .run, .run])
    }

    @Test func eachFifthOfTheHeartRateHasTheSameNumberOfSamples() throws {
        let track = RouteTrack(elapsedSec: seconds(100).map { $0 * 60 }, heartRateBpm: (0..<100).map { Double(100 + $0) })
        let bands = try #require(RouteLensBands.heartRate(track))
        #expect((0..<5).map { step in bands.bands.count { $0 == step } } == [20, 20, 20, 20, 20])
        #expect(bands.breakTexts(unit: .km) == ["120", "140", "160", "180"])
    }

    @Test func aLensWithoutDataIsAbsent() {
        let empty = RouteTrack(elapsedSec: seconds(60))
        #expect(RouteLensBands.power(empty, cpWatts: 300, zoneBoundariesPct: [75, 90, 100, 110]) == nil)
        #expect(RouteLensBands.power(empty, cpWatts: nil, zoneBoundariesPct: []) == nil)
        #expect(RouteLensBands.pace(empty) == nil)
        #expect(RouteLensBands.heartRate(empty) == nil)
        #expect(RouteLensBands.grade(empty) == nil)
        #expect(RouteLensBands.heartRate(RouteTrack(elapsedSec: seconds(60), heartRateBpm: Array(repeating: 150, count: 60))) == nil)
        #expect(RouteLensBands.heartRate(RouteTrack(elapsedSec: [])) == nil)
    }

    // MARK: Target

    @Test func targetKeepsTheTonesOfTheSteps() throws {
        let tones: [MapRouteTone] = [.easy, .inTarget, .over, .under]
        let bands = try #require(RouteLensBands.target(tones))
        #expect(bands.tones == tones)
        #expect(bands.colours(in: light) == light.targetRamp)
        #expect(bands.steps(in: light, unit: .km).map(\.isDashed) == [false, false, false, true])
        #expect(RouteLensBands.target([.easy, .run]) == nil)
    }

    @Test func aWorkStepWithoutAMeasuredPowerIsNotInTarget() throws {
        let bands = try #require(RouteLensBands.target([.inTarget, .run, .route]))
        #expect(bands.bands == [1, nil, nil])
        #expect(bands.tones == [.inTarget, .easy, .easy])
        #expect(bands.colours(in: light) == [light.targetRamp[1], light.easy, light.easy])
    }

    // MARK: Grade

    @Test(arguments: [(-5.1, 0), (-5, 1), (-2.1, 1), (-2, 2), (0, 2), (2, 2), (2.1, 3), (5, 3), (5.1, 4)])
    func aGradeOnABreakBelongsToTheGentlerStep(grade: Double, band: Int) {
        #expect(RouteLensBands.gradeBand(grade) == band)
    }

    @Test func theGradeIsTheRiseOverThirtyMeters() throws {
        // 300 m level, then 300 m up at 4%.
        let distances = (0...60).map { Double($0) * 10 }
        let track = RouteTrack(
            elapsedSec: seconds(61), elevationM: distances.map { max(0, $0 - 300) * 0.04 }, distanceM: distances
        )
        #expect(try #require(track.gradePct[10]) == 0)
        #expect(abs(try #require(track.gradePct[30]) - 2) < 1e-9)
        #expect(abs(try #require(track.gradePct[45]) - 4) < 1e-9)
        #expect(abs(try #require(track.gradePct[60]) - 4) < 1e-9)
        #expect(RouteLensBands.grade(track)?.bands[45] == 3)
    }

    @Test func aStopHasTheGradeOfItsPlace() throws {
        let track = RouteTrack(
            elapsedSec: seconds(8), elevationM: [0, 1, 2, 2, 2, 3, 4, 5], distanceM: [0, 20, 40, 40, 40, 60, 80, 100]
        )
        #expect(track.gradePct[2...4].allSatisfy { abs(($0 ?? 0) - 5) < 1e-9 })
    }

    @Test func aTrackShorterThanTheWindowHasNoGrade() {
        let track = RouteTrack(elapsedSec: seconds(3), elevationM: [0, 1, 2], distanceM: [0, 5, 10])
        #expect(track.gradePct == [nil, nil, nil])
    }

    // MARK: Colours on the map

    @Test func aStretchHasTheBordersAndTheColourOfTheLineOnTheMap() throws {
        let distances = [0.0, 111, 222, 333, 444]
        let track = RouteTrack(line: distances.map(north), profileDistanceM: distances, profileElevationM: [5, 5, 20, 20, 20])
        let bands = try #require(RouteLensBands.grade(track))
        // The start is level, and the climb starts at the second sample.
        #expect(bands.bands == [2, 4, 4, 2, 2])
        let stretches = bands.stretches(of: track)
        #expect(stretches.map(\.band) == [4, 2])
        #expect(zip(stretches.flatMap { [$0.fromM, $0.toM] }, [0, 222, 222, 444]).allSatisfy { abs($0 - $1) < 0.001 })

        let data = MapOverlay.routeGeoJSON(track.line, tones: bands.tones, colours: bands.colours(in: light))
        let root = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let features = try #require(root["features"] as? [[String: Any]])
        let colours = features.compactMap { ($0["properties"] as? [String: Any])?["color"] as? String }
        #expect(colours == stretches.map { "#" + String(light.gradeRamp[$0.band ?? 0], radix: 16, uppercase: true) })
        #expect(features.compactMap { (($0["geometry"] as? [String: Any])?["coordinates"] as? [Any])?.count } == [3, 3])
    }

    @Test func aRowOfPointsEndsWhereTheNextPartHasAnotherColour() {
        func rows(_ values: [Int]) -> [ClosedRange<Int>] { MapOverlay.rows(count: values.count) { values[$0] == values[$1] } }
        #expect(rows([]) == [])
        #expect(rows([1]) == [])
        #expect(rows([1, 2]) == [0...1])
        #expect(rows([1, 1, 2, 2, 1]) == [0...1, 1...3, 3...4])
    }

    @Test func theRouteOverlayHasOneColourPerLine() throws {
        let points = (0..<5).map { north(Double($0) * 100) }
        let data = MapOverlay.routeGeoJSON(points, colours: [0x0A0B0C, 0x0A0B0C, 0xB98C33, 0xB98C33, 0x0A0B0C])
        let root = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let features = try #require(root["features"] as? [[String: Any]])
        #expect(features.compactMap { ($0["properties"] as? [String: Any])?["color"] as? String } == ["#0A0B0C", "#B98C33", "#0A0B0C"])
        #expect(features.compactMap { (($0["geometry"] as? [String: Any])?["coordinates"] as? [Any])?.count } == [2, 3, 2])

        let plain = try #require(try JSONSerialization.jsonObject(with: MapOverlay.routeGeoJSON(points)) as? [String: Any])
        let first = try #require((plain["features"] as? [[String: Any]])?.first)
        #expect((first["properties"] as? [String: Any])?["color"] == nil)
    }
}

@Suite struct RouteTrackTests {
    @Test func theNearestSampleWinsOnEachAxis() {
        let track = RouteTrack(elapsedSec: [0, 1, 2, 60, 61], distanceM: [0, 3, 6, 6, 9])
        #expect(track.index(nearestElapsed: -5) == 0)
        #expect(track.index(nearestElapsed: 1.4) == 1)
        #expect(track.index(nearestElapsed: 40) == 3)
        #expect(track.index(nearestElapsed: 900) == 4)
        #expect(track.index(nearestDistance: 7.4) == 3)
        #expect(track.index(nearestDistance: 8) == 4)
        #expect(track.index(nearestDistance: .nan) == nil)
        #expect(RouteTrack(elapsedSec: []).index(nearestElapsed: 0) == nil)
    }

    @Test func aTapFindsTheNearestPositionWithinItsLimit() {
        let positions: [GeoPoint?] = [nil, north(0), north(10), nil, north(20)]
        let track = RouteTrack(elapsedSec: seconds(5), positions: positions)
        #expect(track.lineIndices == [1, 2, 4])
        #expect(track.index(nearest: north(12), within: 5) == 2)
        #expect(track.index(nearest: north(16), within: 5) == 4)
        #expect(track.index(nearest: north(40), within: 5) == nil)
        // 8 m east at 52 degrees is 8 m, not 13 m.
        let east = GeoPoint(lat: 52, lon: 5 + 8 / (metersPerDegree * cos(52 * .pi / 180)))
        #expect(track.index(nearest: east, within: 8.01) == 1)
        #expect(track.index(nearest: east, within: 7.9) == nil)
    }

    @Test func aTapBetweenTwoSamplesFindsTheNearerOne() {
        let track = RouteTrack(elapsedSec: seconds(3), positions: [north(0), north(100), north(200)])
        #expect(track.index(nearest: north(149), within: 24) == 1)
        #expect(track.index(nearest: north(151), within: 24) == 2)
        #expect(track.index(nearest: north(50), within: 24) != nil)
        // 20 m beside the middle of a part.
        let beside = GeoPoint(lat: north(40).lat, lon: 5 + 20 / (metersPerDegree * cos(52 * .pi / 180)))
        #expect(track.index(nearest: beside, within: 24) == 0)
        #expect(track.index(nearest: beside, within: 19) == nil)
        #expect(RouteTrack(elapsedSec: [0], positions: [north(0)]).index(nearest: north(5), within: 6) == 0)
        #expect(RouteTrack(elapsedSec: [0]).index(nearest: north(0), within: 24) == nil)
    }

    private func steps(_ track: RouteTrack, from start: Int?, forward: Bool, along axis: RouteTrack.Axis, count: Int) -> [Int?] {
        var index = start
        return (0..<count).map { _ in
            index = track.index(stepFrom: index, forward: forward, along: axis)
            return index
        }
    }

    @Test func aStepAlwaysReachesAnotherSample() {
        let coarse = RouteTrack(elapsedSec: [0, 1, 2], distanceM: [0, 500, 1000])
        #expect(steps(coarse, from: nil, forward: true, along: .distance, count: 3) == [1, 2, 2])
        #expect(steps(coarse, from: 2, forward: false, along: .distance, count: 3) == [1, 0, 0])
        #expect(RouteTrack(elapsedSec: []).index(stepFrom: nil, forward: true, along: .time) == nil)
    }

    @Test(arguments: [RouteTrack.Axis.distance, .time])
    func aStepWithoutADistanceUsesTheTime(axis: RouteTrack.Axis) {
        let track = RouteTrack(elapsedSec: seconds(1001), heartRateBpm: seconds(1001))
        #expect(steps(track, from: nil, forward: true, along: axis, count: 2) == [50, 100])
        #expect(steps(track, from: 1000, forward: false, along: axis, count: 2) == [950, 900])
    }

    @Test func aStepOverAPauseLeavesTheLastSampleBeforeIt() {
        let track = RouteTrack(elapsedSec: [0, 10, 20, 1000, 1010])
        #expect(steps(track, from: 2, forward: true, along: .time, count: 2) == [3, 4])
    }

    @Test func theTimePointsReachTheLastSecond() throws {
        let track = RouteTrack(elapsedSec: seconds(3600), powerW: seconds(3600))
        let points = track.timePoints(parts: 240)
        #expect(points.count == 241)
        #expect(points.first == .init(elapsedSec: 0, powerW: 7, heartRateBpm: nil))
        #expect(points.last == .init(elapsedSec: 3599, powerW: 3592, heartRateBpm: nil))
        #expect(RouteTrack(elapsedSec: seconds(3)).timePoints(parts: 240).map(\.elapsedSec) == [0, 1, 2])
        #expect(RouteTrack(elapsedSec: []).timePoints(parts: 240) == [])
    }

    @Test func theMeanCoversTenSecondsAndNotAPause() {
        var values: [Double?] = Array(repeating: 100, count: 20)
        values[10] = 200
        values[3] = nil
        let track = RouteTrack(elapsedSec: seconds(10) + seconds(10).map { $0 + 600 })
        let means = track.mean(values)
        #expect(means[9] == 100)
        #expect(means[3] == nil)
        #expect(means[10] == 120)
        #expect(means[15] == 110)
        #expect(means[16] == 100)
    }

    @Test func aMissingDistanceComesFromThePositionsOrTheSpeed() {
        let positioned = RouteTrack(elapsedSec: seconds(4), positions: [north(0), nil, north(10), north(30)])
        #expect(zip(positioned.distanceM, [0, 0, 10, 30]).allSatisfy { abs($0 - $1) < 0.001 })
        #expect(RouteTrack(elapsedSec: [0, 1, 5], speedMps: [3, 3, 2]).distanceM == [0, 3, 11])
        #expect(RouteTrack(elapsedSec: seconds(4), distanceM: [nil, 5, nil, 4]).distanceM == [0, 5, 5, 5])
        #expect(RouteTrack(elapsedSec: seconds(2), powerW: [1]).powerW == [nil, nil])
    }

    @Test func aRouteHoldsItsPointsAndItsProfileOnOneIndex() throws {
        let track = RouteTrack(
            line: [north(0), north(100), north(400)], profileDistanceM: [0, 101, 202, 303, 404], profileElevationM: [10, 14, 14, 14, 10]
        )
        #expect(track.count == 5)
        #expect(zip(track.distanceM, [0, 100, 200, 300, 400]).allSatisfy { abs($0 - $1) < 0.001 })
        #expect(track.elevationM == [10, 14, 14, 14, 10])
        let middle = try #require(track.positions[2])
        #expect(RoutePolyline.distanceM(middle, north(200)) < 0.01)
        #expect(track.line.count == 5)
        #expect(track.elapsedSec.isEmpty)
        #expect(track.index(nearestElapsed: 0) == nil)
    }

    @Test(arguments: [([], []), ([0, 100], [5]), ([0], [5]), ([100, 0], [5, 6]), ([0, .nan], [5, 6]), ([0, 0], [5, 6])] as [([Double], [Double])])
    func aRouteWithoutAUsableProfileHasNoElevation(distances: [Double], elevations: [Double]) {
        let track = RouteTrack(line: [north(0), north(100)], profileDistanceM: distances, profileElevationM: elevations)
        #expect(track.elevationM == [nil, nil])
        #expect(track.count == 2)
        #expect(RouteLensBands.grade(track) == nil)
    }

    @Test func bucketsHoldTheMeanOfTheirPart() {
        let track = RouteTrack(elapsedSec: seconds(5), distanceM: [0, 10, 20, 90, 100])
        #expect(track.buckets([1, 3, nil, 5, 7], count: 4) == [2, nil, nil, 6])
        #expect(RouteTrack(elapsedSec: []).buckets([], count: 4) == [])
    }
}

@Suite struct MapScaleBarTests {
    @Test(arguments: [
        (1.0, DistanceUnitChoice.km, "50 m", 50.0), (2.5, .km, "200 m", 80), (6.24, .km, "200 m", 32.05), (12.5, .km, "1 km", 80),
        (12.4, .km, "500 m", 40.32), (70, .km, "5 km", 71.43), (0.01, .km, "0.5 m", 50), (1, .mi, "200 ft", 60.96), (25, .mi, "1 mi", 64.37),
    ])
    func theLengthIsRound(scale: Double, unit: DistanceUnitChoice, text: String, width: Double) throws {
        let bar = try #require(MapScaleBar(metersPerPoint: scale, unit: unit))
        #expect(bar.text == text)
        #expect(abs(bar.widthPt - width) < 0.01)
    }

    @Test(arguments: [0, -1, .nan, .infinity])
    func aScaleThatIsNotPositiveHasNoBar(scale: Double) {
        #expect(MapScaleBar(metersPerPoint: scale, unit: .km) == nil)
    }
}

@Suite struct MapViewportTests {
    private let view = MapViewport(left: 0, top: 160, right: 390, bottom: 600)

    @Test(arguments: [(0, 160), (390, 600), (200, 300), (10, 590)])
    func aPlaceInViewMovesNothing(x: Double, y: Double) {
        #expect(view.shift(for: .init(x: x, y: y)) == nil)
    }

    @Test(arguments: [
        ((-20, 300), (-68, 0)), ((400, 300), (58, 0)), ((200, 100), (0, -108)), ((200, 700), (0, 148)), ((-10, 590), (-58, 38)),
    ] as [((Double, Double), (Double, Double))])
    func aPlaceOutOfViewEndsInsideTheMargin(place: (Double, Double), shift: (Double, Double)) {
        #expect(view.shift(for: .init(x: place.0, y: place.1)) == .init(x: shift.0, y: shift.1))
    }

    @Test func aPlaceUnderTheButtonsAtTheRightEdgeMoves() {
        let free = MapViewport(left: 12, top: 200, right: 390 - 68, bottom: 600)
        #expect(free.shift(for: .init(x: 352, y: 240)) == .init(x: 78, y: -8))
        #expect(free.shift(for: .init(x: 300, y: 240)) == nil)
    }

    @Test func aNarrowViewTakesThePlaceInItsMiddle() {
        let narrow = MapViewport(left: 0, top: 0, right: 80, bottom: 400)
        #expect(narrow.shift(for: .init(x: 100, y: 200)) == .init(x: 60, y: 0))
    }
}

@Test func aGradeHasItsSign() {
    #expect([2.14, -1.26, 0.04, -0.04, 0].map(RunFormat.grade) == ["+2.1%", "\u{2212}1.3%", "0.0%", "0.0%", "0.0%"])
}
