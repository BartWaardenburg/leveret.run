import LeveretCore
import SwiftUI

/// The offline map storage: the saved routes on this iPhone and the estimated map region of each route.
///
/// The phone does not store map tiles yet. The screen shows the real size of the saved routes,
/// and labels each region size as an estimate, so it never claims map data that is not on the iPhone.
struct OfflineMapsView: View {
    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        List {
            Section {
                StorageHeader(routeBytes: model.savedRouteBytes, routeCount: model.routes.count)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 8, leading: 4, bottom: 8, trailing: 4))
            }
            Section {
                if model.offlineMapRegions.isEmpty {
                    Text("Save a route to see the estimate of its map region").foregroundStyle(Tokens.Colour.muted)
                }
                ForEach(model.offlineMapRegions) { region in
                    RegionRow(region: region, points: points(region))
                }
            } header: {
                Text("Map regions")
            } footer: {
                Text("Tile packs are not yet available. Each size is an estimate for the map tiles around one saved route. No map tiles are on this iPhone.")
            }
            Section {
                Label("Routes sent to the watch include their own line, so the watch shows the route without iPhone or signal.", systemImage: "applewatch")
                    .font(.system(size: 15))
                    .foregroundStyle(Tokens.Colour.ink)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Tokens.Colour.canvas.ignoresSafeArea())
        .navigationTitle("Offline maps")
    }

    private func points(_ region: OfflineMapRegion) -> [GeoPoint] {
        model.routes.first { $0.id == region.routeId }?.points ?? []
    }
}

/// The bytes of the saved routes on this iPhone.
private struct StorageHeader: View {
    let routeBytes: Int
    let routeCount: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(OfflineMaps.size(routeBytes))
                    .font(Tokens.Font.display(size: 34))
                    .foregroundStyle(Tokens.Colour.ink)
                Text("on this iPhone")
                    .font(.system(size: 15))
                    .foregroundStyle(Tokens.Colour.muted)
            }
            Text("Saved routes · \(routeCount) \(routeCount == 1 ? "route" : "routes")")
                .font(.system(size: 13).monospacedDigit())
                .foregroundStyle(Tokens.Colour.muted)
        }
        .accessibilityElement(children: .combine)
    }
}

/// One planned region: a thumbnail of the route, the estimated size, and the availability of its tile pack.
private struct RegionRow: View {
    let region: OfflineMapRegion
    let points: [GeoPoint]

    var body: some View {
        HStack(spacing: 12) {
            RouteMap(points: points, showKilometres: false)
                .frame(width: 52, height: 44)
                .background(RoundedRectangle(cornerRadius: 8).fill(Tokens.Colour.canvas))
                .clipShape(RoundedRectangle(cornerRadius: 8))
            VStack(alignment: .leading, spacing: 3) {
                Text(region.name)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Tokens.Colour.ink)
                Text("Estimated \(OfflineMaps.size(region.estimatedBytes))")
                    .font(.system(size: 13).monospacedDigit())
                    .foregroundStyle(Tokens.Colour.muted)
            }
            Spacer()
            Text("Not available")
                .font(.system(size: 13))
                .foregroundStyle(Tokens.Colour.muted)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Tile packs are not yet available")
    }
}
