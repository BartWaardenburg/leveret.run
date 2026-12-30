import LeveretCore
import Network
import Observation
import SwiftUI

/// The map card of a run or a route. A tap opens the map in a sheet.
struct RouteMapCard: View {
    let content: RouteMapContent
    let scrub: MapScrub

    @Environment(LeveretPhoneModel.self) private var model
    @State private var camera = MapCamera()
    @State private var isOpen = false

    var body: some View {
        RouteMapSurface(content: content, lens: content.cardLens, scrub: scrub, camera: camera)
            .overlay(alignment: .bottomLeading) {
                MapScaleBarView(camera: camera, unit: model.units).padding(.leading, 10).padding(.bottom, 8)
            }
            .contentShape(.rect)
            .onTapGesture { isOpen = true }
            .overlay(alignment: .bottomTrailing) { if camera.isLive { MapAttribution().padding(6) } }
            .overlay(alignment: .topTrailing) {
                // The touch area is 4 points wider than the circle on each side.
                MapButton("Open map", icon: .expand, size: 16, line: 1.6, diameter: 36) { isOpen = true }.padding(6)
            }
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .fullScreenCover(isPresented: $isOpen) { MapSheetView(content: content) }
    }
}

/// The map of a run or a route, with the best source that this iPhone has.
///
/// The order is: a pack on this iPhone that covers the route, then the tiles of the server when the iPhone
/// has a connection and the server has tiles, then the drawn route on its own. The demo has no server, so it
/// draws the route on its own unless a pack covers it. The drawn route does not move or zoom.
struct RouteMapSurface: View {
    let content: RouteMapContent
    let lens: RouteLens?
    let scrub: MapScrub
    let camera: MapCamera
    var mode = MapMode.inline
    var insets = EdgeInsets()

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.colorScheme) private var colorScheme
    @State private var style: ResolvedMapStyle?
    @State private var line = Memo<LineKey, RouteLine>()

    private struct LineKey: Equatable {
        let content: RouteMapContent
        let lens: RouteLens?
        let scheme: MapScheme
    }

    var body: some View {
        let points = content.track.line
        // The colours follow the loaded style, so a change of the colour scheme never mixes two themes.
        let scheme = style?.scheme ?? MapScheme(colorScheme)
        let line = line.value(for: LineKey(content: content, lens: lens, scheme: scheme)) { content.line(lens, theme: scheme.theme) }
        Group {
            if let style {
                TileMap(style: style, line: line, content: content, scrub: scrub, camera: camera, mode: mode, insets: insets, unit: model.units)
            } else {
                DrawnMap(line: line, content: content, scrub: scrub, mode: mode, insets: insets, unit: model.units)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Route map")
        .task(id: model.mapSourceKey(for: points, scheme: MapScheme(colorScheme))) {
            style = await model.mapStyle(for: points, scheme: MapScheme(colorScheme))
        }
    }
}

/// The tile map with the puck at the selected point. It is a view of its own, so a scrub updates only this view.
private struct TileMap: View {
    let style: ResolvedMapStyle
    let line: RouteLine
    let content: RouteMapContent
    let scrub: MapScrub
    let camera: MapCamera
    let mode: MapMode
    let insets: EdgeInsets
    let unit: DistanceUnitChoice

    var body: some View {
        LeveretMapView(
            style: style, line: line, planned: content.planned, unit: unit, mode: mode,
            puck: scrub.index(in: content.track).flatMap { content.track.positions[$0] }, camera: camera,
            insets: mode == .interactive ? MapButtons.clearing(insets) : insets
        ) { place, reach in
            if let index = content.track.index(nearest: place, within: reach) { scrub.index = index }
        }
    }
}

/// The drawn route with the puck at the selected point.
private struct DrawnMap: View {
    let line: RouteLine
    let content: RouteMapContent
    let scrub: MapScrub
    let mode: MapMode
    let insets: EdgeInsets
    let unit: DistanceUnitChoice

    var body: some View {
        RouteMap(points: line.points, planned: content.planned, tones: line.tones, colours: line.colours, unit: unit, insets: insets)
            .overlay {
                GeometryReader { geometry in
                    let projection = RouteProjection(line.points + content.planned, size: geometry.size, insets: insets)
                    Puck(content: content, scrub: scrub, projection: projection)
                    if mode == .interactive {
                        Color.clear.contentShape(.rect).onTapGesture { place in
                            let reach = Double(LeveretMapView.tapReach) * projection.metersPerPoint
                            if let index = content.track.index(nearest: projection.point(at: place), within: reach) { scrub.index = index }
                        }
                    }
                }
            }
    }

    private struct Puck: View {
        let content: RouteMapContent
        let scrub: MapScrub
        let projection: RouteProjection

        @Environment(\.colorScheme) private var colorScheme

        var body: some View {
            if let index = scrub.index(in: content.track), let position = content.track.positions[index] {
                let theme = MapScheme(colorScheme).theme
                ZStack {
                    Circle().fill(Color(hex: theme.puckHalo).opacity(theme.puckHaloOpacity)).frame(width: PuckStyle.halo, height: PuckStyle.halo)
                    Circle().fill(Color(hex: theme.puckRing)).frame(width: PuckStyle.ring, height: PuckStyle.ring)
                    Circle().fill(Color(hex: theme.puckCore)).frame(width: PuckStyle.core, height: PuckStyle.core)
                }
                .position(projection.place(position))
                .allowsHitTesting(false)
            }
        }
    }
}

/// The network path of this iPhone, for the choice of the map source and the Wi-Fi rule of the downloads.
@MainActor
@Observable
final class MapNetwork {
    /// `true` when the iPhone has a usable path.
    private(set) var isConnected = true
    /// `true` on a cellular path, a personal hotspot, or Low Data Mode.
    private(set) var isExpensive = false
    /// Runs after each change of the path, so a Wi-Fi-only download stops at once on an expensive path.
    @ObservationIgnored var onChange: (@MainActor () -> Void)?
    @ObservationIgnored private let monitor = NWPathMonitor()

    /// Without `followsPath`, the path changes only with ``update(connected:expensive:)``.
    init(followsPath: Bool = true) {
        guard followsPath else { return }
        monitor.pathUpdateHandler = { [weak self] path in
            let connected = path.status == .satisfied
            let expensive = path.isExpensive || path.isConstrained
            Task { @MainActor in self?.update(connected: connected, expensive: expensive) }
        }
        monitor.start(queue: DispatchQueue(label: "run.leveret.map-network"))
    }

    isolated deinit {
        monitor.cancel()
    }

    func update(connected: Bool, expensive: Bool) {
        guard isConnected != connected || isExpensive != expensive else { return }
        if isConnected != connected { isConnected = connected }
        if isExpensive != expensive { isExpensive = expensive }
        onChange?()
    }
}
