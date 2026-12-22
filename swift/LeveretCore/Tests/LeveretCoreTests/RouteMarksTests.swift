import LeveretCore
import Testing

/// A line to the north. One step of 0.001 degrees is about 111 m.
private func line(_ steps: Int) -> [GeoPoint] {
    (0...steps).map { GeoPoint(lat: 52.0 + Double($0) * 0.001, lon: 5.0) }
}

@Test func theMarksCarryTheirDistance() {
    #expect(RouteMarks.distances(line(30), unit: .km).map(\.number) == [1, 2, 3])
    #expect(RouteMarks.distances(line(30), unit: .mi).map(\.number) == [1, 2])
    #expect(RouteMarks.distances(line(5), unit: .km).isEmpty)
    #expect(RouteMarks.distances([], unit: .km).isEmpty)
}

@Test func aLongRouteHasFewerMarks() {
    // 11.1, 24.5 and 111 km.
    #expect(RouteMarks.distances(line(100), unit: .km).map(\.number) == [2, 4, 6, 8, 10])
    #expect(RouteMarks.distances(line(220), unit: .km).map(\.number) == [5, 10, 15, 20])
    #expect(RouteMarks.distances(line(1000), unit: .km).map(\.number) == [20, 40, 60, 80, 100])
}

@Test func aMarkStandsAtItsExactDistance() throws {
    let sparse = [GeoPoint(lat: 52, lon: 5), GeoPoint(lat: 52.03, lon: 5)]
    for mark in RouteMarks.distances(sparse, unit: .km) {
        #expect(abs(RoutePolyline.distanceM(sparse[0], mark.point) - Double(mark.number) * 1000) < 1)
    }
    #expect(RouteMarks.distances(sparse, unit: .km).count == 3)
}

@Test func theStartAndTheFinishOfALoopStandApart() {
    let point = RouteMarks.Place(x: 100, y: 80)
    let layout = RouteMarks.layout(start: point, finish: point, marks: [], diameter: 16)
    #expect(layout.finish.x - layout.start.x == 18)
    #expect(layout.start.y == 80 && layout.finish.y == 80)
    let near = RouteMarks.layout(start: point, finish: .init(x: 100, y: 84), marks: [], diameter: 16)
    #expect(abs(near.finish.y - near.start.y - 18) < 0.001)
}

@Test func marksThatDoNotTouchKeepTheirPlace() {
    let layout = RouteMarks.layout(start: .init(x: 0, y: 0), finish: .init(x: 200, y: 0), marks: [.init(x: 100, y: 0)], diameter: 16)
    #expect(layout.start == .init(x: 0, y: 0) && layout.finish == .init(x: 200, y: 0))
    #expect(layout.shown == [0])
}

@Test func aDistanceMarkUnderAnotherMarkIsLeftOut() {
    let layout = RouteMarks.layout(
        start: .init(x: 0, y: 0), finish: .init(x: 200, y: 0),
        marks: [.init(x: 8, y: 0), .init(x: 60, y: 0), .init(x: 70, y: 0), .init(x: 100, y: 0), .init(x: 195, y: 3)],
        diameter: 16
    )
    #expect(layout.shown == [1, 3])
}
