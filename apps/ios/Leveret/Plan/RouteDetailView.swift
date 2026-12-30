import LeveretCore
import SwiftUI

/// One route: the map, the elevation, the waytype and surface shares, the stretches on the route, and the route actions.
struct RouteDetailView: View {
    let routeId: String

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var renaming: NamedItem?
    @State private var confirmsDelete = false
    /// The new route of `Reverse` or `Out and back`, which the screen opens.
    @State private var variantId: String?
    @State private var scrub = MapScrub()
    @State private var map = Memo<RouteRecord, RouteMapContent>()

    var body: some View {
        if let route = model.routes.first(where: { $0.id == routeId }) {
            content(route)
        } else {
            ContentUnavailableView("Route removed", systemImage: "map")
        }
    }

    private func content(_ route: RouteRecord) -> some View {
        let map = map.value(for: route) { RouteMapContent(route: route) }
        return ScrollView {
            VStack(alignment: .leading, spacing: PhoneLayout.gutter) {
                RouteMapCard(content: map, scrub: scrub).frame(height: 260)
                if map.track.elevationM.contains(where: { $0 != nil }) {
                    ElevationCard(track: map.track, scrub: scrub, unit: model.units)
                }
                AdaptiveRow {
                    Readout(value: RunFormat.distance(meters: route.distanceM, unit: model.units), unit: model.units.symbol, label: "Distance")
                    Readout(value: route.elevationGainM.map(RunFormat.whole) ?? "-", unit: route.elevationGainM == nil ? nil : "m", label: "Climb")
                    Readout(value: route.shape.title, label: "Shape", size: 17)
                }
                .leveretCard()

                let shares = [("Waytype", route.waytypeBreakdown), ("Surface", route.surfaceBreakdown)].filter { !$0.1.isEmpty }
                if !shares.isEmpty {
                    VStack(alignment: .leading, spacing: 14) {
                        ForEach(shares, id: \.0) { ShareBar(title: $0.0, shares: $0.1) }
                    }
                    .leveretCard()
                }

                let stretches = model.activeStretches.filter { $0.routeId == route.id }
                if !stretches.isEmpty || model.unreadableCount(.stretches) > 0 {
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(title: "Stretches", trailing: "\(stretches.count)")
                        UnreadableNotice(.stretch, model.unreadableCount(.stretches))
                        if !stretches.isEmpty { StretchTable(stretches: stretches) }
                    }
                    .leveretCard()
                }

                offlineCard(route)

                GlassEffectContainer(spacing: 10) {
                    AdaptiveRow(spacing: 10) {
                        GlassPill("Reverse", systemImage: "arrow.left.arrow.right") { save(route, outAndBack: false) }
                            .disabled(model.isSavingRoute)
                        GlassPill("Out and back", systemImage: "arrow.uturn.left") { save(route, outAndBack: true) }
                            .disabled(model.isSavingRoute)
                        if let file = gpxFile(route) {
                            ShareLink(item: file) {
                                Label("GPX", systemImage: "square.and.arrow.up").scaledFont(15, weight: .semibold).frame(minHeight: 30)
                            }
                            .buttonStyle(.glass)
                            .tint(Tokens.Colour.ink)
                        }
                    }
                }
            }
            .padding(PhoneLayout.gutter)
        }
        .leveretScreen()
        .navigationTitle(route.name)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("Rename", systemImage: "pencil") { renaming = .route(route) }
                    Group {
                        Button("Reverse", systemImage: "arrow.left.arrow.right") { save(route, outAndBack: false) }
                        Button("Out and back", systemImage: "arrow.uturn.left") { save(route, outAndBack: true) }
                    }
                    .disabled(model.isSavingRoute)
                    if let file = gpxFile(route) {
                        ShareLink(item: file) { Label("Export GPX", systemImage: "square.and.arrow.up") }
                    }
                    Divider()
                    Button("Delete", systemImage: "trash", role: .destructive) { confirmsDelete = true }
                } label: {
                    Label("Route actions", systemImage: "ellipsis")
                        .labelStyle(.iconOnly)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(.rect)
                }
                .confirmationDialog("Delete \(route.name)?", isPresented: $confirmsDelete, titleVisibility: .visible) {
                    Button("Delete route", role: .destructive) {
                        Task { if await model.deleteRoute(id: route.id) { dismiss() } }
                    }
                }
            }
        }
        .onChange(of: map.track) { scrub.index = nil }
        .sheet(item: $renaming) { RenameSheet($0) }
        .navigationDestination(item: $variantId) { RouteDetailView(routeId: $0) }
    }

    private func save(_ route: RouteRecord, outAndBack: Bool) {
        Task { if let saved = await model.saveVariant(of: route, outAndBack: outAndBack) { variantId = saved.id } }
    }

    /// The map pack of this route: its size on this iPhone, or the estimate with a download action.
    private func offlineCard(_ route: RouteRecord) -> some View {
        let state = model.packState(for: route)
        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                SectionTitle(title: "Offline map")
                Spacer()
                OfflinePackControl(routeId: route.id, state: state)
            }
            HStack(alignment: .firstTextBaseline) {
                OfflinePackStatus(state: state)
                Spacer()
                Text(packSize(state))
                    .scaledFont(15, weight: .semibold)
                    .foregroundStyle(Tokens.Colour.ink)
            }
            if let blocker = model.packDownloadBlocker, state.manifest == nil {
                Text(blocker).scaledFont(13).foregroundStyle(Tokens.Colour.muted)
            }
            NavigationLink {
                OfflineMapsView()
            } label: {
                Label("All offline routes", systemImage: "map")
                    .scaledFont(15)
                    .foregroundStyle(Tokens.Colour.olive)
                    .frame(minHeight: PhoneLayout.touchTarget)
                    .contentShape(Rectangle())
            }
        }
        .leveretCard()
    }

    /// The size of the pack on this iPhone, or the estimate of a download.
    private func packSize(_ state: OfflinePackState) -> String {
        switch state {
        case let .notDownloaded(estimatedBytes): "About \(OfflineMaps.size(estimatedBytes))"
        case let .downloading(_, _, bytes): OfflineMaps.size(bytes)
        case let .downloaded(manifest), let .updateAvailable(manifest): OfflineMaps.size(manifest.byteCount)
        case .waitingForWiFi, .failed: ""
        }
    }

    /// Writes the GPX file of the route to the temporary folder and returns its URL.
    private func gpxFile(_ route: RouteRecord) -> URL? {
        let safeName = route.name.components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }.joined(separator: "-")
        let gpx = RoutePolyline.gpx(name: route.name, points: route.points)
        return try? model.exports.write(Data(gpx.utf8), name: "\(safeName.isEmpty ? "route" : safeName).gpx")
    }
}

/// A proportional bar of labelled shares, with a legend of the shares under it.
private struct ShareBar: View {
    let title: String
    let shares: [BreakdownShare]

    private let palette = [Tokens.Colour.deepOlive, Tokens.Colour.olive, Tokens.Colour.ochre, Tokens.Colour.heather, Tokens.Colour.line]

    var body: some View {
        let total = max(shares.reduce(0) { $0 + $1.pct }, 1)
        VStack(alignment: .leading, spacing: 8) {
            Text(title).scaledFont(15, weight: .semibold).foregroundStyle(Tokens.Colour.ink)
            GeometryReader { proxy in
                HStack(spacing: 2) {
                    ForEach(Array(shares.enumerated()), id: \.offset) { index, share in
                        RoundedRectangle(cornerRadius: 2)
                            .fill(palette[index % palette.count])
                            .frame(width: max(2, proxy.size.width * share.pct / total - 2))
                    }
                }
            }
            .frame(height: 10)
            FlowLegend {
                ForEach(Array(shares.enumerated()), id: \.offset) { index, share in
                    HStack(spacing: 5) {
                        Circle().fill(palette[index % palette.count]).frame(width: 7, height: 7)
                        Text("\(share.label) \(RunFormat.fixed(share.pct, digits: 0))%")
                            .scaledFont(13)
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
}
