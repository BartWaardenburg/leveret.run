import LeveretCore
import SwiftUI

/// The offline map packs: the storage on this iPhone, one row per saved route with a line, and the Wi-Fi rule.
///
/// A pack holds the map tiles of a corridor along one route. The screen shows the bytes that the packs
/// take on disk, and the estimate of a pack that is not on this iPhone.
struct OfflineMapsView: View {
    @Environment(LeveretPhoneModel.self) private var model
    @State private var pendingDelete: RouteRecord?
    @State private var freedText: String?
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        @Bindable var model = model
        let routes = model.routes.filter { $0.points.count > 1 }
        let packs = model.offlinePacks
        List {
            Section {
                StorageHeader(
                    storage: model.offlineStorage,
                    freeBytes: model.freeDeviceBytes,
                    packs: model.storedPacks
                )
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 8, leading: 4, bottom: 8, trailing: 4))
            }
            Section {
                if routes.isEmpty {
                    Text("Save a route to download its map")
                        .scaledFont(15)
                        .foregroundStyle(Tokens.Colour.muted)
                } else if !typeSize.isAccessibilitySize {
                    PackColumnHeaders()
                }
                ForEach(routes) { route in
                    let state = packs[route.id] ?? model.packState(for: route)
                    PackRow(route: route, state: state)
                        .swipeActions(edge: .trailing) {
                            if state.manifest != nil {
                                Button("Delete", systemImage: "trash", role: .destructive) { pendingDelete = route }
                            }
                        }
                        .contextMenu {
                            if state.manifest != nil {
                                Button("Delete map pack", systemImage: "trash", role: .destructive) { pendingDelete = route }
                            }
                        }
                }
            } header: {
                Text("Map packs")
            } footer: {
                VStack(alignment: .leading, spacing: 4) {
                    if let freedText { Text(freedText) }
                    if let blocker = model.packDownloadBlocker { Text(blocker) }
                }
            }
            Section {
                Toggle("Download on Wi-Fi only", isOn: $model.downloadOnWiFiOnly)
                    .scaledFont(15)
                    .tint(Tokens.Colour.deepOlive)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Tokens.Colour.canvas.ignoresSafeArea())
        .navigationTitle("Offline routes")
        .task { await model.loadOfflinePacks() }
        .refreshable { await model.loadOfflinePacks() }
        .confirmationDialog(
            pendingDelete.map { "Delete the map pack of \($0.name)?" } ?? "Delete the map pack?",
            isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }),
            titleVisibility: .visible,
            presenting: pendingDelete
        ) { route in
            Button("Delete map pack", role: .destructive) {
                Task {
                    let freed = await model.deletePack(routeId: route.id)
                    freedText = "Freed \(OfflineMaps.size(freed)) from \(route.name)."
                }
            }
        }
    }
}

/// The bytes on this iPhone, the free space, and a bar with the share of each pack.
private struct StorageHeader: View {
    let storage: OfflineStorageBreakdown
    let freeBytes: Int?
    let packs: [OfflinePackManifest]

    private static let palette = [Tokens.Colour.deepOlive, Tokens.Colour.olive, Tokens.Colour.ochre, Tokens.Colour.heather]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    used
                    Spacer(minLength: 8)
                    free
                }
                VStack(alignment: .leading, spacing: 4) {
                    used
                    free
                }
            }
            bar
                .frame(height: 8)
                .accessibilityHidden(true)
            if !packs.isEmpty {
                FlowLegend {
                    ForEach(Array(packs.enumerated()), id: \.element.regionId) { index, pack in
                        HStack(spacing: 5) {
                            RoundedRectangle(cornerRadius: 2)
                                .fill(Self.palette[index % Self.palette.count])
                                .frame(width: 8, height: 8)
                            Text("\(pack.name) \(OfflineMaps.size(pack.byteCount))")
                                .scaledFont(12)
                                .foregroundStyle(Tokens.Colour.muted)
                        }
                    }
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var used: some View {
        Text(OfflineMaps.size(storage.totalBytes))
            .displayFont(34)
            .foregroundStyle(Tokens.Colour.ink)
        Text("used on iPhone")
            .scaledFont(15)
            .foregroundStyle(Tokens.Colour.muted)
    }

    @ViewBuilder private var free: some View {
        if let freeBytes {
            Text("\(ByteCountFormatter.string(fromByteCount: Int64(freeBytes), countStyle: .file)) free")
                .scaledFont(13)
                .foregroundStyle(Tokens.Colour.muted)
        }
    }

    private var bar: some View {
        GeometryReader { proxy in
            let total = Double(max(storage.totalBytes, 1))
            HStack(spacing: 2) {
                ForEach(Array(packs.enumerated()), id: \.element.regionId) { index, pack in
                    Capsule()
                        .fill(Self.palette[index % Self.palette.count])
                        .frame(width: max(3, proxy.size.width * Double(pack.byteCount) / total - 2))
                }
                Capsule().fill(Tokens.Colour.line)
            }
        }
    }
}

/// The column widths of the pack rows. The widths grow with the text size.
private struct PackColumns: DynamicProperty {
    /// The width of a route thumbnail and the space after it.
    static let thumbnail: CGFloat = 52
    static let spacing: CGFloat = 10
    @ScaledMetric(relativeTo: .footnote) var size: CGFloat = 58
    @ScaledMetric(relativeTo: .footnote) var date: CGFloat = 52
}

/// The headers of the size and date columns.
private struct PackColumnHeaders: View {
    private var columns = PackColumns()

    var body: some View {
        HStack(spacing: 8) {
            Text("Route").frame(maxWidth: .infinity, alignment: .leading)
            Text("Size").frame(width: columns.size, alignment: .trailing)
            Text("Saved").frame(width: columns.date, alignment: .trailing)
        }
        .padding(.leading, PackColumns.thumbnail + PackColumns.spacing)
        .scaledFont(11, weight: .semibold)
        .textCase(.uppercase)
        .foregroundStyle(Tokens.Colour.muted)
        .accessibilityHidden(true)
    }
}

/// One saved route: a thumbnail, the name with the size and date columns, and the pack state with its action.
private struct PackRow: View {
    let route: RouteRecord
    let state: OfflinePackState
    private var columns = PackColumns()
    @Environment(\.dynamicTypeSize) private var typeSize

    init(route: RouteRecord, state: OfflinePackState) {
        self.route = route
        self.state = state
    }

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                stacked
            } else {
                HStack(alignment: .top, spacing: PackColumns.spacing) {
                    thumbnail
                    inColumns
                }
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    private var thumbnail: some View {
        RouteMap(points: route.points)
            .frame(width: PackColumns.thumbnail, height: 44)
            .background(RoundedRectangle(cornerRadius: 8).fill(Tokens.Colour.canvas))
            .clipShape(RoundedRectangle(cornerRadius: 8))
            .accessibilityHidden(true)
    }

    private var inColumns: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                name.frame(maxWidth: .infinity, alignment: .leading)
                size.frame(width: columns.size, alignment: .trailing)
                saved.frame(width: columns.date, alignment: .trailing)
            }
            HStack(alignment: .center, spacing: 8) {
                OfflinePackStatus(state: state)
                    .frame(maxWidth: .infinity, alignment: .leading)
                OfflinePackControl(routeId: route.id, state: state)
            }
        }
    }

    /// One value per line with its label, because the column headers hide at the accessibility sizes.
    private var stacked: some View {
        VStack(alignment: .leading, spacing: 6) {
            thumbnail
            name
            Group {
                if !sizeText.isEmpty { LabelledValue(label: "Size") { size } }
                if state.manifest != nil { LabelledValue(label: "Saved") { saved } }
            }
            .scaledFont(13)
            OfflinePackStatus(state: state)
            OfflinePackControl(routeId: route.id, state: state)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var name: some View {
        Text(route.name)
            .scaledFont(15, weight: .semibold)
            .foregroundStyle(Tokens.Colour.ink)
    }

    private var size: some View {
        Text(sizeText)
            .scaledFont(13)
            .foregroundStyle(state.manifest == nil ? Tokens.Colour.muted : Tokens.Colour.ink)
    }

    private var saved: some View {
        Text(state.manifest.map { $0.downloadedAt.formatted(.dateTime.day().month(.abbreviated)) } ?? "")
            .scaledFont(13)
            .foregroundStyle(Tokens.Colour.muted)
    }

    private var sizeText: String {
        switch state {
        case let .notDownloaded(estimatedBytes): OfflineMaps.size(estimatedBytes)
        case let .downloading(_, _, bytes): OfflineMaps.size(bytes)
        case let .downloaded(manifest), let .updateAvailable(manifest): OfflineMaps.size(manifest.byteCount)
        case .waitingForWiFi, .failed: ""
        }
    }
}

/// The line under the route name: what the pack does now.
struct OfflinePackStatus: View {
    let state: OfflinePackState

    var body: some View {
        switch state {
        case .notDownloaded:
            line("Estimated size", colour: Tokens.Colour.muted)
        case .waitingForWiFi:
            line("Waiting for Wi-Fi", colour: Tokens.Colour.ochre)
        case let .downloading(completed, total, _):
            VStack(alignment: .leading, spacing: 3) {
                ProgressView(value: Double(completed), total: Double(max(total, 1)))
                    .tint(Tokens.Colour.deepOlive)
                line("\(completed) of \(total) tiles", colour: Tokens.Colour.muted)
            }
        case let .failed(reason, completed, total):
            line(total > 0 ? "\(reason). \(completed) of \(total) tiles." : reason, colour: Tokens.Colour.deepHeather)
        case .downloaded:
            line("On iPhone", colour: Tokens.Colour.olive)
        case .updateAvailable:
            line("The route or the map changed", colour: Tokens.Colour.ochre)
        }
    }

    private func line(_ text: String, colour: Color) -> some View {
        Text(text).scaledFont(12).foregroundStyle(colour).fixedSize(horizontal: false, vertical: true)
    }
}

/// The action of a pack: download, cancel, retry, update, or the check mark of a current pack.
struct OfflinePackControl: View {
    let routeId: String
    let state: OfflinePackState
    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        switch state {
        case .notDownloaded:
            button("Download") { model.downloadPack(routeId: routeId) }
                .disabled(model.packDownloadBlocker != nil)
        case .waitingForWiFi, .downloading:
            button("Cancel") { model.cancelPack(routeId: routeId) }
        case .failed:
            button("Retry") { model.downloadPack(routeId: routeId) }
                .disabled(model.packDownloadBlocker != nil)
        case .downloaded:
            Image(systemName: "checkmark.circle.fill")
                .scaledFont(20)
                .foregroundStyle(Tokens.Colour.deepOlive)
                .accessibilityLabel("Map pack on iPhone")
        case .updateAvailable:
            button("Update") { model.downloadPack(routeId: routeId) }
                .disabled(model.packDownloadBlocker != nil)
        }
    }

    private func button(_ title: String, action: @escaping () -> Void) -> some View {
        Button(title, action: action).buttonStyle(CompactCapsuleStyle())
    }
}
