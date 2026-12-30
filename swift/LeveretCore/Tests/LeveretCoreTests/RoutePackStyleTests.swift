import Foundation
import LeveretCore
import Testing

@Suite struct RoutePackStyleTests {
    @Test func drawOrderAndHexColorsMatchTheSpec() {
        #expect(RoutePackStyle.drawOrder == [
            .waterArea,
            .woods,
            .open,
            .waterLine,
            .roadMinor,
            .path,
            .roadMajor,
        ])

        #expect(RoutePackStyle.hexColor(of: .waterArea) == "#102A38")
        #expect(RoutePackStyle.hexColor(of: .waterLine) == "#245068")
        #expect(RoutePackStyle.hexColor(of: .woods) == "#1C2E16")
        #expect(RoutePackStyle.hexColor(of: .open) == "#261C23")
        #expect(RoutePackStyle.hexColor(of: .roadMajor) == "#4A514B")
        #expect(RoutePackStyle.hexColor(of: .roadMinor) == "#30362F")
        #expect(RoutePackStyle.hexColor(of: .path) == "#8A8168")
    }

    @Test func widthTableMatchesAllZoomColumnsAndWholeRoute() {
        // 300 m column
        #expect(RoutePackStyle.width(of: .waterArea, spanM: 300) == 0)
        #expect(RoutePackStyle.width(of: .woods, spanM: 300) == 0)
        #expect(RoutePackStyle.width(of: .open, spanM: 300) == 0)
        #expect(RoutePackStyle.width(of: .waterLine, spanM: 300) == 2.0)
        #expect(RoutePackStyle.width(of: .roadMinor, spanM: 300) == 3.0)
        #expect(RoutePackStyle.width(of: .path, spanM: 300) == 1.75)
        #expect(RoutePackStyle.width(of: .roadMajor, spanM: 300) == 5.0)

        // 600 m column
        #expect(RoutePackStyle.width(of: .waterArea, spanM: 600) == 0)
        #expect(RoutePackStyle.width(of: .woods, spanM: 600) == 0)
        #expect(RoutePackStyle.width(of: .open, spanM: 600) == 0)
        #expect(RoutePackStyle.width(of: .waterLine, spanM: 600) == 1.5)
        #expect(RoutePackStyle.width(of: .roadMinor, spanM: 600) == 2.0)
        #expect(RoutePackStyle.width(of: .path, spanM: 600) == 1.25)
        #expect(RoutePackStyle.width(of: .roadMajor, spanM: 600) == 3.5)

        // 1.2 km column
        #expect(RoutePackStyle.width(of: .waterArea, spanM: 1_200) == 0)
        #expect(RoutePackStyle.width(of: .woods, spanM: 1_200) == 0)
        #expect(RoutePackStyle.width(of: .open, spanM: 1_200) == 0)
        #expect(RoutePackStyle.width(of: .waterLine, spanM: 1_200) == 1.5)
        #expect(RoutePackStyle.width(of: .roadMinor, spanM: 1_200) == 1.5)
        #expect(RoutePackStyle.width(of: .path, spanM: 1_200) == 1.0)
        #expect(RoutePackStyle.width(of: .roadMajor, spanM: 1_200) == 3.0)

        // 2.4 km column
        #expect(RoutePackStyle.width(of: .waterArea, spanM: 2_400) == 0)
        #expect(RoutePackStyle.width(of: .woods, spanM: 2_400) == 0)
        #expect(RoutePackStyle.width(of: .open, spanM: 2_400) == nil)
        #expect(RoutePackStyle.width(of: .waterLine, spanM: 2_400) == 1.0)
        #expect(RoutePackStyle.width(of: .roadMinor, spanM: 2_400) == nil)
        #expect(RoutePackStyle.width(of: .path, spanM: 2_400) == 0.75)
        #expect(RoutePackStyle.width(of: .roadMajor, spanM: 2_400) == 2.0)

        // Whole route (lod 1)
        #expect(RoutePackStyle.lod(isWholeRoute: true) == 1)
        #expect(RoutePackStyle.lod(isWholeRoute: false) == 0)
        #expect(RoutePackStyle.width(of: .waterArea, spanM: 10_000, isWholeRoute: true) == 0)
        #expect(RoutePackStyle.width(of: .woods, spanM: 10_000, isWholeRoute: true) == 0)
        #expect(RoutePackStyle.width(of: .open, spanM: 10_000, isWholeRoute: true) == nil)
        #expect(RoutePackStyle.width(of: .waterLine, spanM: 10_000, isWholeRoute: true) == nil)
        #expect(RoutePackStyle.width(of: .roadMinor, spanM: 10_000, isWholeRoute: true) == nil)
        #expect(RoutePackStyle.width(of: .path, spanM: 10_000, isWholeRoute: true) == nil)
        #expect(RoutePackStyle.width(of: .roadMajor, spanM: 10_000, isWholeRoute: true) == 1.5)
    }

    @Test func waterHasAnEdgeOnTheThreeNearZooms() {
        #expect(RoutePackStyle.shorelineHexColor == "#245068")
        for span in [300.0, 600, 1_200] {
            #expect(RoutePackStyle.shorelineWidth(spanM: span) == 1)
            #expect(RoutePackStyle.shorelineWidth(spanM: span, isDimmed: true) == nil)
        }
        #expect(RoutePackStyle.shorelineWidth(spanM: 2_400) == nil)
        #expect(RoutePackStyle.shorelineWidth(spanM: 0, isWholeRoute: true) == nil)
    }

    @Test func chevronsStandFurtherApartOnTheWideMaps() {
        for span in [300.0, 600, 1_200] {
            #expect(RoutePackStyle.chevronSpacing(spanM: span) == 28)
        }
        #expect(RoutePackStyle.chevronSpacing(spanM: 2_400) == 40)
        #expect(RoutePackStyle.chevronSpacing(spanM: 0, isWholeRoute: true) == 40)
    }

    @Test func offRouteSpanRoundsDownToNearestColumn() {
        #expect(RoutePackStyle.spanM(metersPerPoint: 2.0) == 410.0)
        #expect(RoutePackStyle.width(of: .roadMajor, spanM: 599) == 5.0)
        #expect(RoutePackStyle.width(of: .roadMajor, spanM: 1_199) == 3.5)
        #expect(RoutePackStyle.width(of: .roadMajor, spanM: 2_399) == 3.0)
        #expect(RoutePackStyle.width(of: .roadMajor, spanM: 5_000) == 2.0)
    }

    @Test func alwaysOnHidesFillsWaterAndMinorRoadsAndDimsPathAndMajorRoad() {
        for span in [300.0, 600.0, 1_200.0, 2_400.0] {
            for hidden in [RoutePackClass.waterArea, .woods, .open, .waterLine, .roadMinor] {
                #expect(RoutePackStyle.width(of: hidden, spanM: span, isDimmed: true) == nil)
                #expect(RoutePackStyle.opacity(of: hidden, spanM: span, isDimmed: true) == 0)
            }
            #expect(RoutePackStyle.width(of: .path, spanM: span, isDimmed: true) == RoutePackStyle.width(of: .path, spanM: span))
            #expect(RoutePackStyle.width(of: .roadMajor, spanM: span, isDimmed: true) == RoutePackStyle.width(of: .roadMajor, spanM: span))
            #expect(RoutePackStyle.opacity(of: .path, spanM: span, isDimmed: true) == 0.55)
            #expect(RoutePackStyle.opacity(of: .roadMajor, spanM: span, isDimmed: true) == 0.55)
            #expect(RoutePackStyle.opacity(of: .path, spanM: span, isDimmed: false) == 1.0)
        }

        // Whole route in always-on shows only roadMajor at 55% opacity.
        #expect(RoutePackStyle.width(of: .roadMajor, spanM: 5_000, isWholeRoute: true, isDimmed: true) == 1.5)
        #expect(RoutePackStyle.opacity(of: .roadMajor, spanM: 5_000, isWholeRoute: true, isDimmed: true) == 0.55)
        #expect(RoutePackStyle.width(of: .path, spanM: 5_000, isWholeRoute: true, isDimmed: true) == nil)
        #expect(RoutePackStyle.width(of: .waterArea, spanM: 5_000, isWholeRoute: true, isDimmed: true) == nil)
    }
}
