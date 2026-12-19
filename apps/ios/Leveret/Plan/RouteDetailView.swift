import LeveretCore
import SwiftUI

/// One route: the map, the waytype and surface shares, the stretches on the route, and the route actions.
struct RouteDetailView: View {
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
                RouteMap(points: route.points).frame(height: 260)
                HStack(spacing: 24) {
                    Readout(value: RunFormat.distance(meters: route.distanceM), unit: "km", label: "Distance")
                    Readout(value: "\(Int(route.elevationGainM))", unit: "m", label: "Climb")
                    Readout(value: route.shape.title, label: "Shape", size: 17)
                }
                .leveretCard()

                VStack(alignment: .leading, spacing: 14) {
                    ShareBar(title: "Waytype", shares: route.waytypeBreakdown)
                    ShareBar(title: "Surface", shares: route.surfaceBreakdown)
                }
                .leveretCard()

                let stretches = model.stretches.filter { $0.routeId == route.id }
                if !stretches.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(title: "Stretches", trailing: "\(stretches.count)")
                        EqualColumns(texts: ["Length m", "Grade %", "Runs", "PR"]) { _, text in ColumnLabel(text: text) }
                            .accessibilityHidden(true)
                        ForEach(stretches) { stretch in
                            VStack(alignment: .leading, spacing: 4) {
                                HStack {
                                    Text(stretch.name).font(.system(size: 15, weight: .semibold)).foregroundStyle(Tokens.Colour.ink)
                                    Spacer()
                                    Sparkline(values: stretch.attempts.sorted { $0.date < $1.date }.map(\.elapsedSeconds), colour: Tokens.Colour.ochre)
                                        .frame(width: 64, height: 20)
                                }
                                EqualColumns(texts: [
                                    "\(Int(stretch.distanceM))",
                                    RunFormat.fixed(stretch.avgGradePct, digits: 1),
                                    "\(stretch.attempts.count)",
                                    stretch.bestSeconds.map { RunFormat.duration(seconds: $0) } ?? "-",
                                ]) { index, text in
                                    Text(text)
                                        .font(.system(size: 15, weight: index == 3 ? .semibold : .regular).monospacedDigit())
                                        .foregroundStyle(index == 3 ? Tokens.Colour.ink : Tokens.Colour.muted)
                                }
                            }
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel(stretchLabel(stretch))
                        }
                    }
                    .leveretCard()
                }

                offlineCard(route)

                GlassEffectContainer(spacing: 10) {
                    HStack(spacing: 10) {
                        GlassPill("Reverse", systemImage: "arrow.left.arrow.right") {
                            Task { await model.saveVariant(of: route, outAndBack: false) }
                        }
                        GlassPill("Out and back", systemImage: "arrow.uturn.left") {
                            Task { await model.saveVariant(of: route, outAndBack: true) }
                        }
                        if let file = gpxFile(route) {
                            ShareLink(item: file) {
                                Label("GPX", systemImage: "square.and.arrow.up").font(.system(size: 15, weight: .semibold))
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

    private func offlineCard(_ route: RouteRecord) -> some View {
        let region = model.offlineMapRegions.first { $0.routeId == route.id }
        return NavigationLink {
            OfflineMapsView()
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 6) {
                    SectionTitle(title: "Offline region")
                    Label(regionText(region), systemImage: "map")
                        .font(.system(size: 15))
                        .foregroundStyle(Tokens.Colour.muted)
                }
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Tokens.Colour.muted)
            }
            .leveretCard()
        }
        .buttonStyle(.plain)
    }

    /// The stretch for VoiceOver, with the units that the column headers show.
    private func stretchLabel(_ stretch: StretchRecord) -> String {
        let best = stretch.bestSeconds.map { "PR \(RunFormat.duration(seconds: $0))" } ?? "no PR"
        return "\(stretch.name), \(Int(stretch.distanceM)) meters, \(RunFormat.fixed(stretch.avgGradePct, digits: 1)) percent, \(stretch.attempts.count) runs, \(best)"
    }

    private func regionText(_ region: OfflineMapRegion?) -> String {
        guard let region else { return "No map region" }
        return "Estimated \(OfflineMaps.size(region.estimatedBytes)). Tile packs not yet available."
    }

    /// Writes the GPX file of the route to the temporary folder and returns its URL.
    private func gpxFile(_ route: RouteRecord) -> URL? {
        let safeName = route.name.components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }.joined(separator: "-")
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(safeName.isEmpty ? "route" : safeName).gpx")
        do {
            try RoutePolyline.gpx(name: route.name, points: route.points).write(to: url, atomically: true, encoding: .utf8)
            return url
        } catch {
            return nil
        }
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
            Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Tokens.Colour.ink)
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
            HStack(spacing: 14) {
                ForEach(Array(shares.enumerated()), id: \.offset) { index, share in
                    HStack(spacing: 5) {
                        Circle().fill(palette[index % palette.count]).frame(width: 7, height: 7)
                        Text("\(share.label) \(Int(share.pct.rounded())) %")
                            .font(.system(size: 13).monospacedDigit())
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
}
