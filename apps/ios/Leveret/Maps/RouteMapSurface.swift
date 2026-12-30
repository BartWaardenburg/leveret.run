import LeveretCore
import Network
import Observation
import SwiftUI

/// The map of a set of route points, with the best source that this iPhone has.
///
/// The order is: a pack on this iPhone that covers the route, then the tiles of the server when the iPhone
/// has a connection and the server has tiles, then the drawn route on its own. The demo has no server, so it
/// draws the route on its own unless a pack covers it.
struct RouteMapSurface: View {
    let points: [GeoPoint]
    /// The planned route, as a pale line under the route.
    var planned: [GeoPoint] = []
    /// The tone of each point on the map, for example the step of a run at that point.
    var tones: [MapRouteTone] = []

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.colorScheme) private var colorScheme
    @State private var style: ResolvedMapStyle?

    var body: some View {
        Group {
            if let style {
                LeveretMapView(style: style, points: points, planned: planned, tones: tones, unit: model.units)
                    .overlay(alignment: .bottomTrailing) { MapAttribution().padding(6) }
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel("Route map")
            } else {
                RouteMap(points: points, planned: planned, tones: tones, unit: model.units)
            }
        }
        .task(id: model.mapSourceKey(for: points, scheme: MapScheme(colorScheme))) {
            style = await model.mapStyle(for: points, scheme: MapScheme(colorScheme))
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
