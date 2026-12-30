import LeveretCore
import SwiftUI
import UIKit

/// The map of a run or a route over the whole screen, with the lenses, the map buttons and the docked scrubber.
struct MapSheetView: View {
    let content: RouteMapContent

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.openURL) private var openURL
    /// The sheet has its own point, so the haptics of the page under it stay quiet.
    @State private var scrub = MapScrub()
    @State private var camera = MapCamera()
    @State private var lens: RouteLens?
    /// The bottom of the pills, the bottom of the legend and the top of the scale bar, which limit the free part of the map.
    @State private var topEdge: CGFloat = 0
    @State private var legendEdge: CGFloat = 0
    @State private var bottomEdge: CGFloat = 0
    @State private var height: CGFloat = 0

    init(content: RouteMapContent) {
        self.content = content
        _lens = State(initialValue: content.firstLens)
    }

    var body: some View {
        ZStack {
            RouteMapSurface(
                content: content, lens: lens, scrub: scrub, camera: camera, mode: .interactive,
                insets: EdgeInsets(top: max(topEdge, lens == nil ? 0 : legendEdge), leading: 12, bottom: max(0, height - bottomEdge), trailing: 12)
            )
            .ignoresSafeArea()
            VStack(spacing: 0) {
                topControls.onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: { topEdge = $0 }
                HStack(alignment: .top, spacing: 16) {
                    if let bands = content.bands(of: lens) {
                        LensLegend(bands: bands, theme: MapScheme(colorScheme).theme, unit: model.units, scale: scale)
                            .padding(.top, 10)
                            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: { legendEdge = $0 }
                    }
                    Spacer(minLength: 0)
                    MapButtons(camera: camera).padding(.top, 20)
                }
                .padding(.horizontal, MapButtons.edge)
                Spacer(minLength: 0)
                VStack(spacing: 11) {
                    HStack(alignment: .bottom) {
                        MapScaleBarView(camera: camera, unit: model.units)
                        Spacer()
                        // The drawn route holds no data of the map tiles.
                        if camera.isLive { MapAttribution() }
                    }
                    .padding(.leading, 16)
                    .padding(.trailing, 12)
                    .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { bottomEdge = $0 }
                    if !DockedScrubber.lanes(of: content).isEmpty { DockedScrubber(content: content, scrub: scrub) }
                }
                .padding(.bottom, 8)
            }
            .ignoresSafeArea(edges: .bottom)
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height + $0.safeAreaInsets.top + $0.safeAreaInsets.bottom } action: { height = $0 }
        .background(Color(hex: MapScheme(colorScheme).theme.ground).ignoresSafeArea())
        .alert(
            problemTitle, isPresented: Binding { camera.locationProblem != nil } set: { if !$0 { camera.locationProblem = nil } },
            presenting: camera.locationProblem
        ) { problem in
            if problem == .notAllowed, let settings = URL(string: UIApplication.openSettingsURLString) {
                Button("Open Settings") { openURL(settings) }
            }
            Button("OK", role: .cancel) {}
        } message: { problem in
            switch problem {
            case .notAllowed: Text("Allow Leveret to use your location in Settings.")
            case .notFound: Text("Try again outside, with a clear view of the sky.")
            case .outsidePack: Text("The offline map covers only the area around this route.")
            }
        }
    }

    private var problemTitle: String {
        switch camera.locationProblem {
        case .notAllowed: "Location is off"
        case .outsidePack: "You are outside this map"
        case .notFound, nil: "No location found"
        }
    }

    private var scale: PowerScale {
        if case let .run(_, _, scale) = content.subject { scale } else { .watts }
    }

    // MARK: Top

    private var topControls: some View {
        VStack(spacing: 10) {
            HStack(spacing: 12) {
                MapButton("Close map", icon: .close, size: 16, line: 1.7) { dismiss() }
                Spacer(minLength: 0)
                Text(content.title)
                    .scaledFont(15, weight: .semibold)
                    .foregroundStyle(MapChrome.ink)
                    .lineLimit(1)
                    .padding(.horizontal, 14)
                    .frame(minHeight: 36)
                    .mapGlass(in: .capsule, interactive: false)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                Color.clear.frame(width: PhoneLayout.touchTarget, height: 1)
            }
            .padding(.horizontal, 16)
            if choices.count > 1 { pills }
        }
    }

    /// The lenses of the picker. A route also has the plain line, as `nil`.
    private var choices: [RouteLens?] {
        (content.subject == .route ? [nil] : []) + content.lenses.map { Optional($0.lens) }
    }

    private var pills: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(choices, id: \.self) { choice in
                    let isChosen = choice == lens
                    Button { lens = choice } label: {
                        Text(choice?.title ?? "Route")
                            .scaledFont(15, weight: isChosen ? .semibold : .medium)
                            .foregroundStyle(isChosen ? MapChrome.paper : MapChrome.ink)
                            .padding(.horizontal, 14)
                            .frame(minHeight: 36)
                            .modifier(PillGround(isChosen: isChosen))
                            .contentShape(.rect.inset(by: -4))
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isChosen ? .isSelected : [])
                }
            }
            .padding(.horizontal, 16)
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Route colours")
    }

    private struct PillGround: ViewModifier {
        let isChosen: Bool

        func body(content: Content) -> some View {
            if isChosen { content.background(Capsule().fill(MapChrome.ink)) } else { content.mapGlass(in: .capsule) }
        }
    }
}

/// The buttons at the right edge of the map. The drawn route has no camera, so it has no buttons.
struct MapButtons: View {
    /// The space between the buttons and the edge of the screen.
    static let edge: CGFloat = 16

    let camera: MapCamera

    /// `insets` with space for the buttons at the right edge, so the ring of the puck never stands under a button.
    static func clearing(_ insets: EdgeInsets) -> EdgeInsets {
        var insets = insets
        insets.trailing = max(insets.trailing, edge + PhoneLayout.touchTarget + PuckStyle.ring / 2)
        return insets
    }

    var body: some View {
        if camera.isLive {
            VStack(spacing: 10) {
                MapButton("Fit route", icon: .fit, size: 18, line: 1.7) { camera.fitRoute() }
                MapButton("My location", icon: .locate, size: 18, line: 1.5) { camera.showLocation() }
                if camera.isTurned {
                    MapButton(label: "Turn map to north") { camera.turnNorth() } icon: { CompassNeedle(heading: camera.heading) }
                }
            }
        }
    }
}
