import LeveretCore
import Testing

@Test func aRouteLineDecodesAndEncodes() {
    let points = RoutePolyline.decode("52.35,4.90;52.36,4.91")
    #expect(points == [GeoPoint(lat: 52.35, lon: 4.90), GeoPoint(lat: 52.36, lon: 4.91)])
    #expect(RoutePolyline.decode(RoutePolyline.encode(points)) == points)
}

/// The example of the encoded polyline format, which the server uses for each stored route.
@Test func anEncodedRouteLineDecodesAndEncodes() {
    let points = [GeoPoint(lat: 38.5, lon: -120.2), GeoPoint(lat: 40.7, lon: -120.95), GeoPoint(lat: 43.252, lon: -126.453)]
    let text = "_p~iF~ps|U_ulLnnqC_mqNvxq`@"
    #expect(RoutePolyline.decode(text) == points)
    #expect(RoutePolyline.encode(points) == text)
    #expect(RoutePolyline.encode([]).isEmpty)
}

@Test func aDamagedEncodedLineDecodesAsEmpty() {
    // A cut value, a latitude without a longitude, a character outside the format, and a value without an end.
    #expect(RoutePolyline.decode("_p~iF~ps|U_").isEmpty)
    #expect(RoutePolyline.decode("_p~iF").isEmpty)
    #expect(RoutePolyline.decode("_p~iF ~ps|U").isEmpty)
    #expect(RoutePolyline.decode(String(repeating: "~", count: 80)).isEmpty)
    // Three steps of 38.5 degrees go past the pole.
    #expect(RoutePolyline.decode("_p~iF?_p~iF?_p~iF?").isEmpty)
}

@Test func aMalformedRouteLineDecodesAsEmpty() {
    #expect(RoutePolyline.decode("poly_xyz").isEmpty)
    #expect(RoutePolyline.decode("52.35,4.90;91,4.0").isEmpty)
    #expect(RoutePolyline.decode("52.35;4.90").isEmpty)
    #expect(RoutePolyline.decode("").isEmpty)
}

@Test func reverseAndOutAndBackKeepTheLine() {
    let points = [GeoPoint(lat: 0, lon: 0), GeoPoint(lat: 0, lon: 0.01), GeoPoint(lat: 0.01, lon: 0.01)]
    #expect(RoutePolyline.reversed(points) == Array(points.reversed()))
    let outAndBack = RoutePolyline.outAndBack(points)
    #expect(outAndBack.count == 5)
    #expect(outAndBack.first == outAndBack.last)
    #expect(abs(RoutePolyline.lengthM(outAndBack) - 2 * RoutePolyline.lengthM(points)) < 1e-6)
}

@Test func theHaversineLengthOfOneDegreeOfLatitudeIsAbout111Km() {
    let length = RoutePolyline.lengthM([GeoPoint(lat: 0, lon: 0), GeoPoint(lat: 1, lon: 0)])
    #expect(abs(length - 111_195) < 1)
}

@Test func gpxEscapesTheNameAndListsEachPoint() {
    let gpx = RoutePolyline.gpx(name: "Park & <loop>", points: [GeoPoint(lat: 52.35, lon: 4.9)])
    #expect(gpx.contains("<name>Park &amp; &lt;loop&gt;</name>"))
    #expect(gpx.contains("<trkpt lat=\"52.350000\" lon=\"4.900000\"/>"))
    #expect(gpx.hasPrefix("<?xml"))
}

@Test func gpxEscapesQuotesAndDropsControlCharacters() {
    #expect(RoutePolyline.xmlEscaped("Bart's \"hill\"") == "Bart&apos;s &quot;hill&quot;")
    #expect(RoutePolyline.xmlEscaped("Loop\u{0}\u{1B}\tEast") == "Loop\tEast")
    let gpx = RoutePolyline.gpx(name: "A\u{7}<B>", points: [])
    #expect(gpx.contains("<name>A&lt;B&gt;</name>"))
    #expect(gpx.contains("<trkseg>\n    </trkseg>"))
}

@Test func gpxOfAReversedRouteStartsAtTheOldEnd() {
    let points = [GeoPoint(lat: 52.35, lon: 4.9), GeoPoint(lat: 52.36, lon: 4.91)]
    let gpx = RoutePolyline.gpx(name: "Loop", points: RoutePolyline.reversed(points))
    let first = gpx.range(of: "lat=\"52.360000\"")
    let second = gpx.range(of: "lat=\"52.350000\"")
    #expect(first != nil && second != nil)
    if let first, let second { #expect(first.lowerBound < second.lowerBound) }
}

private let intervals: [PreparedStep] = [
    PreparedStep(name: "Warm-up", kind: .warmUp, end: .time(seconds: 900), target: .none),
    PreparedStep(name: "Rep 1", kind: .work, end: .time(seconds: 180), target: .power(minWatts: 330, maxWatts: 350)),
    PreparedStep(name: "Easy", kind: .recovery, end: .time(seconds: 120), target: .none),
    PreparedStep(name: "Rep 2", kind: .work, end: .time(seconds: 180), target: .power(minWatts: 330, maxWatts: 350)),
    PreparedStep(name: "Easy", kind: .recovery, end: .time(seconds: 120), target: .none),
    PreparedStep(name: "Rep 3", kind: .work, end: .time(seconds: 180), target: .power(minWatts: 330, maxWatts: 350)),
    PreparedStep(name: "Cool-down", kind: .coolDown, end: .distance(meters: 2400), target: .none),
]

@Test func theStripWidthsAddUpToTheFullStrip() {
    #expect(WorkoutStripLayout.seconds(intervals) == [900, 180, 120, 180, 120, 180, 600])
    let fractions = WorkoutStripLayout.fractions(intervals)
    #expect(fractions.count == 7)
    #expect(fractions[0].start == 0)
    #expect(abs(fractions.map(\.width).reduce(0, +) - 1) < 1e-12)
    #expect(abs(fractions[6].start + fractions[6].width - 1) < 1e-12)
    #expect(WorkoutStripLayout.fractions([]).isEmpty)
}

@Test func theStructureLineFoldsRepeatedReps() {
    #expect(WorkoutStripLayout.structureLine(intervals) == "15 min warm-up, 3 x 3 min, 2 min easy, 2.4 km cool-down")
}

@Test func theStructureLineTakesTheRecoveryAfterTheLastRep() {
    func line(lastRecovery seconds: Double) -> String {
        let last = PreparedStep(name: "Easy", kind: .recovery, end: .time(seconds: seconds), target: .none)
        return WorkoutStripLayout.structureLine(Array(intervals.dropLast()) + [last] + intervals.suffix(1))
    }
    #expect(line(lastRecovery: 120) == "15 min warm-up, 3 x 3 min, 2 min easy, 2.4 km cool-down")
    #expect(line(lastRecovery: 300) == "15 min warm-up, 3 x 3 min, 2 min easy, 5 min easy, 2.4 km cool-down")
}

@Test func theStructureLineShowsARecoveryWithAnotherEnd() {
    var steps = Array(intervals[1...5])
    steps[3] = PreparedStep(name: "Easy", kind: .recovery, end: .time(seconds: 240), target: .none)
    #expect(WorkoutStripLayout.structureLine(steps) == "2 x 3 min, 2 min easy, 4 min easy, 3 min")
}

@Test func thePlannedDistanceCountsTimeAtThePace() {
    let meters = WorkoutStripLayout.plannedMeters(intervals, paceSecPerKm: 300)
    // 1680 s of time steps at 300 s/km is 5.6 km, plus the 2.4 km cool-down.
    #expect(abs(meters - 8000) < 1e-9)
}
