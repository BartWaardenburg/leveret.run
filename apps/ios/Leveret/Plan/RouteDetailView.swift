import LeveretCore
import SwiftUI

/// One route: the map, the waytype and surface shares, the stretches on the route, and the route actions.
struct RouteDetailView: View {
    private static let stretchLabels = ["Length m", "Grade %", "Attempts", "PR"]

    let routeId: String

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var confirmsDelete = false

    var body: some View {
        if let route = model.routes.first(where: { $0.id == routeId }) {
            content(route)
        } else {
            ContentUnavailableView("Route removed", systemImage: "map")
        }
    }

    private func content(_ route: RouteRecord) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: PhoneLayout.gutter) {
                RouteMapSurface(points: route.points).frame(height: 260)
                AdaptiveRow {
                    Readout(value: RunFormat.distance(meters: route.distanceM, unit: model.units), unit: model.units.symbol, label: "Distance")
                    Readout(value: RunFormat.whole(route.elevationGainM), unit: "m", label: "Climb")
                    Readout(value: route.shape.title, label: "Shape", size: 17)
                }
                .leveretCard()

                VStack(alignment: .leading, spacing: 14) {
                    ShareBar(title: "Waytype", shares: route.waytypeBreakdown)
                    ShareBar(title: "Surface", shares: route.surfaceBreakdown)
                }
                .leveretCard()

                let stretches = model.stretches.filter { $0.routeId == route.id }
                if !stretches.isEmpty || model.unreadableCount(.stretches) > 0 {
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(title: "Stretches", trailing: "\(stretches.count)")
                        UnreadableNotice(.stretch, model.unreadableCount(.stretches))
                        if !stretches.isEmpty {
                            ColumnGroup {
                                EqualColumnHeaders(labels: Self.stretchLabels)
                                stretchRows(stretches)
                            }
                        }
                    }
                    .leveretCard()
                }

                offlineCard(route)

                GlassEffectContainer(spacing: 10) {
                    AdaptiveRow(spacing: 10) {
                        GlassPill("Reverse", systemImage: "arrow.left.arrow.right") {
                            Task { await model.saveVariant(of: route, outAndBack: false) }
                        }
                        GlassPill("Out and back", systemImage: "arrow.uturn.left") {
                            Task { await model.saveVariant(of: route, outAndBack: true) }
                        }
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
                    Button("Reverse", systemImage: "arrow.left.arrow.right") {
                        Task { await model.saveVariant(of: route, outAndBack: false) }
                    }
                    Button("Make out-and-back", systemImage: "arrow.uturn.left") {
                        Task { await model.saveVariant(of: route, outAndBack: true) }
                    }
                    if let file = gpxFile(route) {
                        ShareLink(item: file) { Label("Export GPX", systemImage: "square.and.arrow.up") }
                    }
                    Divider()
                    Button("Delete", systemImage: "trash", role: .destructive) { confirmsDelete = true }
                } label: {
                    Image(systemName: "ellipsis")
                }
                .accessibilityLabel("Route actions")
            }
        }
        .confirmationDialog("Delete \(route.name)?", isPresented: $confirmsDelete, titleVisibility: .visible) {
            Button("Delete route", role: .destructive) {
                Task { if await model.deleteRoute(id: route.id) { dismiss() } }
            }
        }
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

    /// The rows of the stretches. The ideal width of a name is zero, so a long name wraps and does not stack the columns.
    @ViewBuilder
    private func stretchRows(_ stretches: [StretchRecord]) -> some View {
        ForEach(stretches) { stretch in
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text(stretch.name).scaledFont(15, weight: .semibold).foregroundStyle(Tokens.Colour.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(minWidth: 0, idealWidth: 0, maxWidth: .infinity, alignment: .leading)
                    Sparkline(values: stretch.attempts.sorted { $0.date < $1.date }.map(\.elapsedSeconds), colour: Tokens.Colour.ochre)
                        .frame(width: 64, height: 20)
                }
                if stretch.isIncomplete == true { Text("Incomplete").scaledFont(13).foregroundStyle(Tokens.Colour.muted) }
                EqualColumns(texts: [
                    RunFormat.whole(stretch.distanceM),
                    RunFormat.shown(stretch.avgGradePct, digits: 1),
                    "\(stretch.attempts.count)",
                    stretch.bestSeconds.map { RunFormat.duration(seconds: $0) } ?? "-",
                ], labels: Self.stretchLabels) { index, text in
                    Text(text)
                        .scaledFont(15, weight: index == 3 ? .semibold : .regular)
                        .foregroundStyle(index == 3 ? Tokens.Colour.ink : Tokens.Colour.muted)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(stretchLabel(stretch))
        }
    }

    /// The stretch for VoiceOver, with the units that the column headers show.
    private func stretchLabel(_ stretch: StretchRecord) -> String {
        let best = stretch.bestSeconds.map { "PR \(RunFormat.duration(seconds: $0))" } ?? "no PR"
        return "\(stretch.name), \(RunFormat.whole(stretch.distanceM)) meters, \(RunFormat.shown(stretch.avgGradePct, digits: 1)) percent, \(stretch.attempts.count) runs, \(best)" + (stretch.isIncomplete == true ? ", incomplete" : "")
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
