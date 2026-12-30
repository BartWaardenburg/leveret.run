import Foundation
import LeveretCore
import SwiftUI
import Testing
import UIKit
@testable import Leveret

/// The content of the map sheet: the elevation of a route, the lenses with data, and the marks of a scrub.
@MainActor @Suite struct RouteMapTests {
    private static let route = Sample.route(id: "loop", name: "Loop")

    /// The route as the server sends it, with `elevation` as the raw JSON of that field.
    private func decoded(elevation: String?) throws -> RouteRecord {
        let data = try JSONEncoder().encode(Self.route)
        var object = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        if let elevation { object["elevation"] = try JSONSerialization.jsonObject(with: Data(elevation.utf8)) }
        return try JSONDecoder().decode(RouteRecord.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private static func profile(source: String) -> String {
        #"{"source":"\#(source)","distanceM":[0,400,800,1200],"elevationM":[10,14,30,12]}"#
    }

    @Test func aRouteWithoutAProfileHasNoElevationAndNoLens() throws {
        let route = try decoded(elevation: nil)
        #expect(route.elevation == nil)
        #expect(route.track.elevationM.allSatisfy { $0 == nil })
        let content = RouteMapContent(route: route)
        #expect(content.lenses.isEmpty)
        #expect(content.firstLens == nil)
        #expect(DockedScrubber.lanes(of: content).isEmpty)
    }

    @Test func aMeasuredProfileGivesTheGradeLensAndTheElevationLane() throws {
        let route = try decoded(elevation: Self.profile(source: "terrain"))
        #expect(route.elevation?.elevationM == [10, 14, 30, 12])
        let content = RouteMapContent(route: route)
        #expect(content.lenses.map(\.lens) == [.grade])
        #expect(DockedScrubber.lanes(of: content) == [.elevation])
        let line = content.line(.grade, theme: DesignTokens.Map.light)
        #expect(line.points.count == line.colours.count)
        #expect(line.points.count == line.tones.count)
    }

    @Test func anInventedProfileShowsNoElevation() throws {
        let route = try decoded(elevation: Self.profile(source: "synthetic"))
        #expect(route.elevation != nil)
        #expect(RouteMapContent(route: route).lenses.isEmpty)
    }

    /// Ten minutes at 3 m/s to the north, with a sample each second.
    private static func track(power: Double? = nil) -> RouteTrack {
        let seconds = (0...600).map(Double.init)
        let none = [Double?](repeating: nil, count: seconds.count)
        return RouteTrack(
            elapsedSec: seconds, powerW: seconds.map { second in power.map { $0 + second / 10 } }, heartRateBpm: none,
            speedMps: seconds.map { 3 + $0 / 1000 }, elevationM: none, distanceM: seconds.map { $0 * 3 },
            positions: seconds.map { GeoPoint(lat: 52.1 + $0 * 0.00003, lon: 4.9) }
        )
    }

    private func content(_ track: RouteTrack) -> RouteMapContent {
        RouteMapContent(
            run: Sample.run(id: "run", title: "Easy"), track: track, planned: [], steps: [], scale: .watts,
            zoneBoundariesPct: SettingsRecord.defaultZoneBoundariesPct
        )
    }

    @Test func aRunShowsOnlyTheLensesWithData() {
        let pace = content(Self.track())
        #expect(pace.lenses.map(\.lens) == [.pace])
        #expect(pace.cardLens == nil)
        #expect(pace.firstLens == .pace)
        #expect(DockedScrubber.lanes(of: pace) == [.pace])
        #expect(content(Self.track(power: 200)).lenses.map(\.lens) == [.power, .pace])
    }

    @Test func theScrubMarksChangeAtAWholeKilometerAndAtAStep() throws {
        let track = Self.track()
        #expect(ScrubMarks.wholeUnits(track, at: 333, unit: .km) == 0)
        #expect(ScrubMarks.wholeUnits(track, at: 334, unit: .km) == 1)
        #expect(ScrubMarks.wholeUnits(track, at: 536, unit: .mi) == 0)
        #expect(ScrubMarks.wholeUnits(track, at: 537, unit: .mi) == 1)
        #expect(ScrubMarks.step(track, at: 10, steps: []) == nil)
    }

    @Test func aScrubPastTheEndOfATrimmedRunHasNoPoint() {
        let scrub = MapScrub()
        scrub.index = 601
        #expect(scrub.index(in: Self.track()) == nil)
        scrub.index = 600
        #expect(scrub.index(in: Self.track()) == 600)
    }

    @Test func aLongProfileKeepsItsEndsAndItsGradeRuns() throws {
        let count = 3000
        let track = RouteTrack(
            line: [GeoPoint(lat: 52.1, lon: 4.9), GeoPoint(lat: 52.4, lon: 4.9)],
            profileDistanceM: (0..<count).map { Double($0) * 10 }, profileElevationM: (0..<count).map { 50 + 30 * sin(Double($0) / 60) }
        )
        let profile = ElevationProfile(track)
        #expect(profile.columns.count <= 320)
        #expect(profile.columns.first?.share == 0)
        #expect(abs(try #require(profile.columns.last).share - 1) < 0.001)
        #expect(profile.stretches == RouteLensBands.grade(track)?.stretches(of: track))
        #expect(profile.stretches.first?.fromM == 0)
        #expect(profile.stretches.last?.toM == track.lengthM)
        for (stretch, next) in zip(profile.stretches, profile.stretches.dropFirst()) { #expect(stretch.toM == next.fromM) }
    }

    @Test func thePuckNeverStandsUnderTheMapButtons() throws {
        let insets = EdgeInsets(top: 200, leading: 12, bottom: 220, trailing: 12)
        let size = CGSize(width: 390, height: 844)
        let free = MapViewport(size: size, insets: MapButtons.clearing(insets))
        let shift = try #require(free.shift(for: .init(x: 352, y: 240)))
        #expect(352 - shift.x <= free.right - MapViewport.marginPt)
    }

    @Test func aMapThatLeavesClearsItsCamera() {
        let (camera, coordinator) = (MapCamera(), LeveretMapView.Coordinator())
        camera.attach(coordinator)
        camera.show(metersPerPoint: 3, heading: 40)
        #expect(camera.isLive && camera.isTurned)
        camera.detach(coordinator)
        #expect(!camera.isLive && !camera.isTurned)
        #expect(camera.metersPerPoint == 0)
    }

    @Test func aMapThatLeavesKeepsTheCameraOfANewerMap() {
        let (camera, old, new) = (MapCamera(), LeveretMapView.Coordinator(), LeveretMapView.Coordinator())
        camera.attach(old)
        camera.attach(new)
        camera.show(metersPerPoint: 3, heading: 0)
        camera.detach(old)
        #expect(camera.isLive)
    }

    @Test func theDistanceAndTheTimeFitTheScrubberAtTheLargestText() {
        func width(isStacked: Bool) -> CGFloat {
            let place = DockPlace(parts: ["12.40 km", "1:15:48"], isStacked: isStacked).fixedSize()
            let host = UIHostingController(rootView: place.environment(\.dynamicTypeSize, .accessibility5))
            return host.sizeThatFits(in: CGSize(width: 10_000, height: 10_000)).width
        }
        // A phone of 375 points without the margins and the padding of the scrubber.
        #expect(width(isStacked: true) <= 311)
        #expect(width(isStacked: false) > 311)
    }
}
