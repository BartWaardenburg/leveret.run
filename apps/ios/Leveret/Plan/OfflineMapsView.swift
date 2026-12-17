import LeveretCore
import Network
import SwiftUI

/// The offline map regions on this iPhone: the storage split, the region of each route, and the Wi-Fi rule.
struct OfflineMapsView: View {
    @Environment(LeveretPhoneModel.self) private var model
    @AppStorage("offline-maps-wifi-only") private var wifiOnly = true
    @State private var network = NetworkPathWatcher()
    @State private var message: String?

    var body: some View {
        let storage = model.offlineStorage
        List {
            Section {
                StorageHeader(storage: storage)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets(top: 8, leading: 4, bottom: 8, trailing: 4))
            }
            Section {
                if model.offlineMapRegions.isEmpty {
                    Text("Save a route to add its map region").foregroundStyle(Tokens.Colour.muted)
                }
                ForEach(model.offlineMapRegions) { region in
                    RegionRow(region: region, points: points(region)) { download(region) }
                        .swipeActions {
                            if region.state != .notDownloaded {
                                Button("Remove", role: .destructive) { model.removeOfflineRegion(routeId: region.routeId) }
                            }
                        }
                }
            } header: {
                Text("Map regions")
            } footer: {
                Text("Each region covers the corridor of one saved route. Sizes are estimates for the map tiles.")
            }
            if let message {
                Section {
                    Label(message, systemImage: "wifi.exclamationmark")
                        .font(.system(size: 15))
                        .foregroundStyle(Tokens.Colour.deepHeather)
                }
            }
            Section {
                Toggle("Download on Wi-Fi only", isOn: $wifiOnly)
                    .tint(Tokens.Colour.olive)
            } footer: {
                Text("Routes sent to the watch include their own line, so the watch shows the route without iPhone or signal.")
            }
        }
        .scrollContentBackground(.hidden)
        .background(Tokens.Colour.canvas.ignoresSafeArea())
        .navigationTitle("Offline maps")
        .onAppear { network.start() }
        .onDisappear { network.stop() }
    }

    private func points(_ region: OfflineMapRegion) -> [GeoPoint] {
        model.routes.first { $0.id == region.routeId }?.points ?? []
    }

    private func download(_ region: OfflineMapRegion) {
        if wifiOnly, !network.isOnWiFi {
            message = "Connect to Wi-Fi, or turn off Wi-Fi only, to download \(region.name)."
            return
        }
        message = nil
        model.storeOfflineRegion(routeId: region.routeId)
    }
}

/// The total on this iPhone and the split bar of map regions and saved routes.
private struct StorageHeader: View {
    let storage: OfflineStorageBreakdown

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(OfflineMaps.size(storage.totalBytes))
                    .font(Tokens.Font.display(size: 34))
                    .foregroundStyle(Tokens.Colour.ink)
                Text("on this iPhone")
                    .font(.system(size: 15))
                    .foregroundStyle(Tokens.Colour.muted)
            }
            GeometryReader { proxy in
                HStack(spacing: 2) {
                    Capsule().fill(Tokens.Colour.deepOlive)
                        .frame(width: max(storage.regionBytes > 0 ? 4 : 0, (proxy.size.width - 2) * storage.regionShare))
                    Capsule().fill(Tokens.Colour.olive.opacity(0.6))
                }
            }
            .frame(height: 6)
            HStack(spacing: 16) {
                legend(Tokens.Colour.deepOlive, "Map regions \(OfflineMaps.size(storage.regionBytes))")
                legend(Tokens.Colour.olive.opacity(0.6), "Saved routes \(OfflineMaps.size(storage.routeBytes))")
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func legend(_ colour: Color, _ text: String) -> some View {
        HStack(spacing: 6) {
            RoundedRectangle(cornerRadius: 2).fill(colour).frame(width: 8, height: 8)
            Text(text).font(.system(size: 13).monospacedDigit()).foregroundStyle(Tokens.Colour.muted)
        }
    }
}

/// One region: a thumbnail of the route, the size and age, and the state or the download action.
private struct RegionRow: View {
    let region: OfflineMapRegion
    let points: [GeoPoint]
    let onDownload: () -> Void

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
                Text(detail)
                    .font(.system(size: 13).monospacedDigit())
                    .foregroundStyle(Tokens.Colour.muted)
            }
            Spacer()
            trailing
        }
        .padding(.vertical, 2)
    }

    private var detail: String {
        let size = OfflineMaps.size(region.bytes)
        guard let date = region.downloadedAt else { return size }
        return "\(size) · Updated \(date.formatted(.relative(presentation: .named)))"
    }

    @ViewBuilder private var trailing: some View {
        switch region.state {
        case .downloaded:
            Label("Downloaded", systemImage: "checkmark.circle.fill")
                .labelStyle(.iconOnly)
                .font(.system(size: 20))
                .foregroundStyle(Tokens.Colour.olive)
                .accessibilityLabel("Downloaded")
        case .updateAvailable:
            Button("Update", action: onDownload)
                .buttonStyle(.bordered)
                .tint(Tokens.Colour.ochre)
                .accessibilityLabel("Update available, update \(region.name)")
        case .notDownloaded:
            Button("Download", action: onDownload)
                .buttonStyle(.bordered)
                .tint(Tokens.Colour.olive)
        }
    }
}

/// Watches the network path, so the Wi-Fi only rule can block a download on a cellular connection.
@MainActor
@Observable
final class NetworkPathWatcher {
    private(set) var isOnWiFi = true
    private var monitor: NWPathMonitor?

    func start() {
        guard monitor == nil else { return }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let onWiFi = path.status == .satisfied && (path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet))
            Task { @MainActor in self?.isOnWiFi = onWiFi }
        }
        monitor.start(queue: DispatchQueue(label: "run.leveret.network-path"))
        self.monitor = monitor
    }

    func stop() {
        monitor?.cancel()
        monitor = nil
    }
}
