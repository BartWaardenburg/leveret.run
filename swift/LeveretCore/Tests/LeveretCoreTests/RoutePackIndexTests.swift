import Foundation
import LeveretCore
import Testing

private func makeFeature(
    kind: RoutePackClass, lod: UInt8 = 0, points: [RoutePoint]
) -> RoutePack.Feature {
    let xs = points.map(\.x)
    let ys = points.map(\.y)
    let bounds = RouteBounds(
        minX: xs.min() ?? 0, minY: ys.min() ?? 0,
        maxX: xs.max() ?? 0, maxY: ys.max() ?? 0
    )
    return RoutePack.Feature(
        kind: kind, lod: lod, isPolygon: kind.isPolygon, rings: [points], bounds: bounds, pointCount: points.count
    )
}

private func makeDenseLine(kind: RoutePackClass, x: Double, y: Double, count: Int) -> RoutePack.Feature {
    let points = (0..<count).map { i in RoutePoint(x: x + Double(i) * 0.1, y: y) }
    return makeFeature(kind: kind, lod: 0, points: points)
}

@Suite struct RoutePackIndexTests {
    @Test func windowReturnsTouchingFeaturesAndExcludesDistantOnesAcrossHeadings() {
        let nearNorth = makeFeature(kind: .path, points: [RoutePoint(x: 0, y: 80), RoutePoint(x: 10, y: 120)])
        let nearEast = makeFeature(kind: .roadMajor, points: [RoutePoint(x: 90, y: 0), RoutePoint(x: 130, y: 10)])
        let diagonal = makeFeature(kind: .waterArea, points: [RoutePoint(x: 60, y: 60), RoutePoint(x: 80, y: 60), RoutePoint(x: 80, y: 80)])
        let farAway = makeFeature(kind: .woods, points: [RoutePoint(x: 2_000, y: 2_000), RoutePoint(x: 2_100, y: 2_000), RoutePoint(x: 2_100, y: 2_100)])
        let overviewOnly = makeFeature(kind: .roadMajor, lod: 1, points: [RoutePoint(x: 0, y: 0), RoutePoint(x: 50, y: 50)])

        let index = RoutePackIndex(features: [nearNorth, nearEast, diagonal, farAway, overviewOnly])

        for heading in [0.0, 45.0, 90.0] {
            let transform = RouteMapTransform(
                center: RoutePoint(x: 0, y: 0),
                headingDegrees: heading,
                metersPerPoint: 1.5,
                anchor: RoutePoint(x: 102.5, y: 155)
            )
            let window = transform.window(width: 205, height: 251)
            let detail = index.features(in: window, lod: 0)
            let allDetail = Set(detail.values.flatMap(\.self))

            #expect(allDetail.contains(0))
            #expect(allDetail.contains(1))
            #expect(allDetail.contains(2))
            #expect(!allDetail.contains(3))
            #expect(!allDetail.contains(4))

            let overview = index.features(in: window, lod: 1)
            #expect(overview == [.roadMajor: [4]])
        }
    }

    @Test func affineMatchesApplyAndWindowEnclosesEveryScreenCorner() {
        let width = 205.0
        let height = 251.0
        for heading in [0.0, 45.0, 90.0, 217.0] {
            let transform = RouteMapTransform(
                center: RoutePoint(x: 340, y: -120),
                headingDegrees: heading,
                metersPerPoint: 2.5,
                anchor: RoutePoint(x: width * 0.5, y: height * 0.62)
            )
            let affine = transform.affine
            for sample in [RoutePoint(x: 340, y: -120), RoutePoint(x: 500, y: 40), RoutePoint(x: 100, y: -300)] {
                let direct = transform.apply(sample)
                let fast = affine.apply(sample)
                #expect(abs(direct.x - fast.x) < 1e-9)
                #expect(abs(direct.y - fast.y) < 1e-9)
            }

            let window = transform.window(width: width, height: height)
            let screenCenter = affine.apply(window.center)
            #expect(abs(screenCenter.x - width / 2) < 1e-9)
            #expect(abs(screenCenter.y - height / 2) < 1e-9)

            // Every corner of the screen lies on the boundary of the window circle.
            let expectedRadius = (width * width + height * height).squareRoot() * 0.5 * transform.metersPerPoint
            #expect(abs(window.radiusM - expectedRadius) < 1e-9)
        }
    }

    @Test func frameBudgetDropsRoadMinorFirstThenPathToStayUnder6000Points() {
        let window = RouteMapWindow(center: RoutePoint(x: 0, y: 0), radiusM: 500)

        // Total 5,500 points: nothing dropped.
        let underCap = RoutePackIndex(features: [
            makeDenseLine(kind: .roadMajor, x: 0, y: 0, count: 2_500),
            makeDenseLine(kind: .path, x: 0, y: 10, count: 2_000),
            makeDenseLine(kind: .roadMinor, x: 0, y: 20, count: 1_000),
        ])
        let resUnder = underCap.features(in: window, lod: 0)
        #expect(resUnder[.roadMajor] == [0])
        #expect(resUnder[.path] == [1])
        #expect(resUnder[.roadMinor] == [2])

        // Total 6,500 points: dropping roadMinor (1,000) leaves 5,500 <= 6,000, so path stays.
        let dropMinorOnly = RoutePackIndex(features: [
            makeDenseLine(kind: .roadMajor, x: 0, y: 0, count: 3_000),
            makeDenseLine(kind: .path, x: 0, y: 10, count: 2_500),
            makeDenseLine(kind: .roadMinor, x: 0, y: 20, count: 1_000),
        ])
        let resMinorDropped = dropMinorOnly.features(in: window, lod: 0)
        #expect(resMinorDropped[.roadMajor] == [0])
        #expect(resMinorDropped[.path] == [1])
        #expect(resMinorDropped[.roadMinor] == nil)

        // Total 7,500 points: dropping roadMinor (1,000) leaves 6,500 > 6,000, so path (2,000) also drops -> 4,500.
        let dropBoth = RoutePackIndex(features: [
            makeDenseLine(kind: .roadMajor, x: 0, y: 0, count: 4_500),
            makeDenseLine(kind: .path, x: 0, y: 10, count: 2_000),
            makeDenseLine(kind: .roadMinor, x: 0, y: 20, count: 1_000),
        ])
        let resBothDropped = dropBoth.features(in: window, lod: 0)
        #expect(resBothDropped[.roadMajor] == [0])
        #expect(resBothDropped[.path] == nil)
        #expect(resBothDropped[.roadMinor] == nil)

        // Even if remaining classes exceed 6,000, trimming enforces the hard 6,000-point cap.
        let extremeFeatures = (0..<4).map { i in
            makeDenseLine(kind: .roadMajor, x: 0, y: Double(i), count: 2_500)
        }
        let extremeIndex = RoutePackIndex(features: extremeFeatures)
        let resExtreme = extremeIndex.features(in: window, lod: 0)
        let keptPoints = resExtreme.values.flatMap(\.self).reduce(0) { $0 + extremeFeatures[$1].pointCount }
        #expect(keptPoints <= RoutePackIndex.maxFramePoints)
        #expect(keptPoints == 5_000)
    }

    @Test func distantWindowAndHugeFiniteRadiusStayFastAndNeverTrap() {
        let near = makeFeature(kind: .path, points: [RoutePoint(x: 0, y: 0), RoutePoint(x: 50, y: 50)])
        let index = RoutePackIndex(features: [near])

        // Runner 100 km off-route with a 50 km window radius is disjoint from the pack and returns empty quickly.
        let distant = RouteMapWindow(center: RoutePoint(x: 100_000, y: 100_000), radiusM: 50_000)
        let distantTime = ContinuousClock().measure {
            #expect(index.features(in: distant, lod: 0).isEmpty)
        }
        #expect(distantTime < .milliseconds(50))

        // Huge finite radius clamps to the occupied cell range without trapping at Int conversion.
        let huge = RouteMapWindow(center: RoutePoint(x: 0, y: 0), radiusM: 1e300)
        let hugeTime = ContinuousClock().measure {
            #expect(index.features(in: huge, lod: 0) == [.path: [0]])
        }
        #expect(hugeTime < .milliseconds(50))
    }

    @Test func hiddenClassesDoNotConsumeFrameBudgetAndPreserveVisiblePaths() {
        let window = RouteMapWindow(center: RoutePoint(x: 0, y: 0), radiusM: 500)

        // Always-on mode hides woods and open: 5,500 points of woods must not evict 1,500 points of path.
        let dimmedIndex = RoutePackIndex(features: [
            makeDenseLine(kind: .woods, x: 0, y: 0, count: 5_500),
            makeDenseLine(kind: .path, x: 0, y: 10, count: 1_500),
            makeDenseLine(kind: .roadMajor, x: 0, y: 20, count: 1_000),
        ])
        let dimmedVisible = RoutePackStyle.visibleClasses(spanM: 600, isDimmed: true)
        let dimmedResult = dimmedIndex.features(in: window, lod: 0, visibleClasses: dimmedVisible)
        #expect(dimmedResult[.woods] == nil)
        #expect(dimmedResult[.path] == [1])
        #expect(dimmedResult[.roadMajor] == [2])

        // 2.4 km zoom hides open and roadMinor: 5,500 points of open must not evict 1,500 points of path.
        let zoom2400Index = RoutePackIndex(features: [
            makeDenseLine(kind: .open, x: 0, y: 0, count: 5_500),
            makeDenseLine(kind: .roadMinor, x: 0, y: 5, count: 2_000),
            makeDenseLine(kind: .path, x: 0, y: 10, count: 1_500),
            makeDenseLine(kind: .roadMajor, x: 0, y: 20, count: 1_000),
        ])
        let zoom2400Visible = RoutePackStyle.visibleClasses(spanM: 2_400, isDimmed: false)
        let zoom2400Result = zoom2400Index.features(in: window, lod: 0, visibleClasses: zoom2400Visible)
        #expect(zoom2400Result[.open] == nil)
        #expect(zoom2400Result[.roadMinor] == nil)
        #expect(zoom2400Result[.path] == [2])
        #expect(zoom2400Result[.roadMajor] == [3])
    }
}
