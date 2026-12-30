import Foundation
import LeveretCore
import Testing

/// One meter is one point, north is up, and the runner at (0, 0) stands at (100, 100) on the screen.
private let transform = RouteMapTransform(
    center: RoutePoint(x: 0, y: 0), headingDegrees: 0, metersPerPoint: 1, anchor: RoutePoint(x: 100, y: 100)
)

private func places(
    _ points: [(Double, Double)], marks: [RoutePoint] = [], visible: RouteBounds? = nil
) -> [RouteChevron] {
    RouteChevrons.places(
        ahead: points.map { RoutePoint(x: $0.0, y: $0.1) }, transform: transform, spacingPt: 28, firstPt: 20,
        marks: marks, visible: visible
    )
}

private func isNear(_ a: Double, _ b: Double) -> Bool { abs(a - b) < 0.001 }

@Suite struct RouteChevronsTests {
    @Test func aStraightLineHasEvenChevronsThatPointAlongIt() {
        let chevrons = places([(0, 0), (0, 30), (0, 100)])
        #expect(chevrons.count == 3)
        for (chevron, y) in zip(chevrons, [80.0, 52, 24]) {
            #expect(isNear(chevron.x, 100) && isNear(chevron.y, y) && isNear(chevron.angle, -.pi / 2))
        }
    }

    @Test func theSpacingIsInPointsAndTheAngleFollowsTheTurnOfTheMap() throws {
        let turned = RouteMapTransform(
            center: RoutePoint(x: 0, y: 0), headingDegrees: 90, metersPerPoint: 2, anchor: RoutePoint(x: 100, y: 100)
        )
        let chevrons = RouteChevrons.places(
            ahead: [RoutePoint(x: 0, y: 0), RoutePoint(x: 100, y: 0)], transform: turned, spacingPt: 28, firstPt: 20
        )
        #expect(chevrons.count == 2)
        let first = try #require(chevrons.first)
        #expect(isNear(first.x, 100) && isNear(first.y, 80) && isNear(first.angle, -.pi / 2))
    }

    /// The line is 330 points long: 3 places north, 3 east, 1 south and 5 west.
    @Test func aLoopThatCrossesItselfKeepsTheDirectionOfEachPass() {
        let chevrons = places([(0, 0), (0, 100), (60, 100), (60, 50), (-60, 50)])
        #expect(chevrons.count == 12)
        let north = chevrons.filter { isNear($0.angle, -.pi / 2) }
        let west = chevrons.filter { isNear(abs($0.angle), .pi) }
        #expect(north.count == 3 && north.allSatisfy { isNear($0.x, 100) })
        #expect(west.count == 5 && west.allSatisfy { isNear($0.y, 50) })
        #expect(west.contains { $0.x > 100 } && west.contains { $0.x < 100 })
    }

    @Test func anOutAndBackPointsBothWays() {
        let chevrons = places([(0, 0), (0, 100), (0, 0)])
        #expect(chevrons.map { $0.angle < 0 } == [true, true, true, false, false, false, false])
        #expect(chevrons.allSatisfy { isNear($0.x, 100) && isNear(abs($0.angle), .pi / 2) })
    }

    @Test func aReturnChevronOnAnOppositeOneIsLeftOut() {
        let chevrons = places([(0, 0), (0, 90), (0, 0)])
        #expect(chevrons.map(\.y).map { $0.rounded() } == [80, 52, 24])
        #expect(chevrons.allSatisfy { $0.angle < 0 })
    }

    /// The return leg meets the first leg at (0, 48), where the first leg has a chevron.
    @Test func aCrossingChevronOnAnEarlierOneStays() {
        let chevrons = places([(0, 0), (0, 100), (60, 100), (60, 48), (-60, 48)])
        let atCrossing = chevrons.filter { abs($0.x - 100) < 6.5 && abs($0.y - 52) < 6.5 }
        #expect(atCrossing.count == 2)
    }

    @Test func aNarrowLoopKeepsTheChevronsOfBothLegs() {
        let chevrons = places([(0, 0), (0, 86), (8, 86), (8, 0)])
        #expect(chevrons.map { $0.angle < 0 } == [true, true, true, false, false, false])
    }

    @Test func aChevronThatIsLeftOutDoesNotCountForTheLimit() {
        let chevrons = places([(0, 0), (0, 90), (0, 0), (5000, 0)])
        #expect(chevrons.count == 40)
        #expect(chevrons.filter { isNear($0.angle, 0) }.count == 37)
    }

    @Test func aLineShorterThanTheFirstPlaceHasNoChevron() {
        #expect(places([(0, 0), (0, 19)]).isEmpty)
        #expect(places([(0, 0), (0, 0)]).isEmpty)
        #expect(places([(0, 0)]).isEmpty)
        #expect(places([]).isEmpty)
    }

    @Test func aLongLineKeepsTheFortyChevronsNearestToTheRunner() throws {
        let chevrons = places([(0, 0), (0, 5000)])
        #expect(chevrons.count == 40)
        let last = try #require(chevrons.last)
        #expect(isNear(last.y, 100 - 20 - 39 * 28))
    }

    @Test func aChevronNearAMarkIsLeftOutAndTheOthersStay() {
        let line = [(0.0, 0.0), (0.0, 100.0)]
        #expect(places(line, marks: [RoutePoint(x: 100, y: 65.9)]).map(\.y).map { $0.rounded() } == [80, 24])
        #expect(places(line, marks: [RoutePoint(x: 100, y: 66)]).count == 3)
        #expect(places(line, marks: [RoutePoint(x: 113.9, y: 52)]).count == 2)
    }

    @Test func aPartThatComesBackOnTheScreenKeepsItsChevrons() {
        let screen = RouteBounds(minX: 0, minY: 0, maxX: 200, maxY: 200)
        let chevrons = places([(0, 0), (0, 5000), (50, 5000), (50, -100)], visible: screen)
        #expect(chevrons.count > 8 && chevrons.count < 40)
        #expect(chevrons.contains { $0.angle > 0 })
        #expect(chevrons.allSatisfy { (0...200).contains($0.x) && (0...200).contains($0.y) })
    }
}
