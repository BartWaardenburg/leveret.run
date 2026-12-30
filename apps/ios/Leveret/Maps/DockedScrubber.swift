import LeveretCore
import SwiftUI

/// The glass panel at the bottom of the map sheet: one lane of the run over the distance, with the value of the selected point.
struct DockedScrubber: View {
    /// The measure that the lane shows.
    enum Lane: String, CaseIterable, Identifiable {
        case power = "Power"
        case pace = "Pace"
        case heart = "Heart"
        case elevation = "Elevation"

        var id: String { rawValue }
    }

    let content: RouteMapContent
    let scrub: MapScrub

    @Environment(LeveretPhoneModel.self) private var model
    @State private var lane: Lane

    init(content: RouteMapContent, scrub: MapScrub) {
        self.content = content
        self.scrub = scrub
        _lane = State(initialValue: Self.lanes(of: content).first ?? .elevation)
    }

    /// The lanes with data. A saved route has only its elevation.
    static func lanes(of content: RouteMapContent) -> [Lane] {
        let track = content.track
        guard track.lengthM > 0 else { return [] }
        return Lane.allCases.filter { lane in
            switch lane {
            case .power: track.powerW.contains { $0 != nil }
            case .pace: track.speedMps.contains { ($0 ?? 0) > RouteLensBands.standstillMps }
            case .heart: track.heartRateBpm.contains { $0 != nil }
            case .elevation: track.elevationM.contains { $0 != nil }
            }
        }
    }

    var body: some View {
        let lanes = Self.lanes(of: content)
        VStack(spacing: 12) {
            if lanes.count > 1 { picker(lanes) }
            DockReadout(content: content, lane: lane, scrub: scrub)
            Group {
                if lane == .elevation {
                    ElevationStripView(track: content.track, scrub: scrub, unit: model.units, style: .dock)
                } else {
                    LaneChart(track: content.track, lane: lane, scrub: scrub, unit: model.units)
                }
            }
            .frame(height: 64)
            .overlay { ScrubSurface(track: content.track, scrub: scrub) }
            .accessibilityHidden(true)
        }
        .padding(EdgeInsets(top: 14, leading: 24, bottom: 26, trailing: 24))
        .background { ScrubHaptics(scrub: scrub, track: content.track, unit: model.units, steps: steps) }
        .mapGlass(in: .rect(cornerRadius: 36), interactive: false)
        .padding(.horizontal, 8)
    }

    private var steps: [RunStepResult] {
        if case let .run(_, steps, _) = content.subject { steps } else { [] }
    }

    private func picker(_ lanes: [Lane]) -> some View {
        HStack(spacing: 0) {
            ForEach(lanes) { choice in
                let isChosen = choice == lane
                Button { lane = choice } label: {
                    Text(choice.rawValue)
                        .scaledFont(13, weight: isChosen ? .semibold : .medium)
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
                        .foregroundStyle(isChosen ? MapChrome.ink : MapChrome.muted)
                        .frame(maxWidth: .infinity, minHeight: 30)
                        .background {
                            if isChosen {
                                RoundedRectangle(cornerRadius: 7, style: .continuous).fill(MapChrome.segment)
                                    .shadow(color: Tokens.Colour.cardShadow.opacity(0.12), radius: 1, y: 1)
                            }
                        }
                        .contentShape(.rect.inset(by: -7))
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(isChosen ? .isSelected : [])
            }
        }
        .padding(2)
        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(MapChrome.well))
    }
}

/// Takes a drag over the full area of a lane. The selected point is the nearest sample by distance.
private struct ScrubSurface: View {
    let track: RouteTrack
    let scrub: MapScrub

    var body: some View {
        GeometryReader { geometry in
            Color.clear.contentShape(.rect).gesture(DragGesture(minimumDistance: 0).onChanged { drag in
                let share = min(1, max(0, drag.location.x / max(1, geometry.size.width)))
                scrub.index = track.index(nearestDistance: share * track.lengthM)
            })
        }
    }
}

/// The value of the lane at the selected point, or the average of the run without one.
private struct DockReadout: View {
    let content: RouteMapContent
    let lane: DockedScrubber.Lane
    let scrub: MapScrub

    @Environment(LeveretPhoneModel.self) private var model
    @State private var pace = Memo<RouteTrack, [Double?]>()

    var body: some View {
        let index = scrub.index(in: content.track)
        let main = index.map { value(at: $0) } ?? average
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline) {
                number(main)
                Spacer(minLength: 8)
                DockPlace(parts: placeParts(index), isStacked: false)
            }
            VStack(alignment: .leading, spacing: 4) {
                number(main).minimumScaleFactor(0.6)
                DockPlace(parts: placeParts(index), isStacked: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(index == nil ? "\(lane.rawValue), whole \(content.subject == .route ? "route" : "run")" : "\(lane.rawValue) at the selected point")
        .accessibilityValue("\(main.text) \(main.spoken), \(placeParts(index).joined(separator: ", "))")
        .scrubAdjustable(scrub, track: content.track)
    }

    /// A value with its unit on the screen and for VoiceOver.
    private struct Shown {
        let text: String
        let unit: String
        let spoken: String
    }

    private func number(_ shown: Shown) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Text(shown.text).scaledFont(28, weight: .semibold).tracking(-0.56).foregroundStyle(MapChrome.ink)
            Text(shown.unit).scaledFont(15).foregroundStyle(MapChrome.muted)
        }
        .lineLimit(1)
    }

    /// The distance with the time of a run, or with the grade of a route.
    private func placeParts(_ index: Int?) -> [String] {
        let track = content.track
        let distance = model.units.text(meters: index.map { track.distanceM[$0] } ?? track.lengthM, digits: 2)
        guard case let .run(run, _, _) = content.subject else {
            return [distance, index.flatMap { track.gradePct[$0] }.map(RunFormat.grade)].compactMap(\.self)
        }
        return [distance, RunFormat.duration(seconds: index.map { track.elapsedSec[$0] } ?? Double(run.durationSec))]
    }

    private var average: Shown {
        guard case let .run(run, _, _) = content.subject else {
            let heights = content.track.elevationM.compactMap { $0 }
            return Shown(text: "\(RunFormat.shown(heights.min() ?? 0, digits: 0)) to \(RunFormat.shown(heights.max() ?? 0, digits: 0))", unit: "m", spoken: "meters")
        }
        switch lane {
        case .power: return power(run.averagePowerW)
        case .pace: return pace(run.paceSecPerKm)
        case .heart: return heart(run.averageHeartRateBpm)
        case .elevation: return Shown(text: run.elevationGainM.map(RunFormat.whole) ?? "-", unit: "m climb", spoken: "meters of climb")
        }
    }

    private func value(at index: Int) -> Shown {
        let track = content.track
        switch lane {
        case .power: return power(track.powerW[index])
        case .pace: return pace(self.pace.value(for: track) { track.paces }[index])
        case .heart: return heart(track.heartRateBpm[index])
        case .elevation:
            return Shown(text: track.elevationM[index].map { RunFormat.shown($0, digits: 0) } ?? "-", unit: "m", spoken: "meters")
        }
    }

    private func power(_ watts: Double?) -> Shown {
        let scale: PowerScale = if case let .run(_, _, scale) = content.subject { scale } else { .watts }
        return Shown(text: watts.map(scale.number) ?? "-", unit: scale.unit, spoken: scale.spokenUnit)
    }

    private func pace(_ seconds: Double?) -> Shown {
        Shown(text: seconds.map { RunFormat.pace(secondsPerKm: $0, unit: model.units) } ?? "-", unit: model.units.paceSymbol, spoken: model.units.spokenPace)
    }

    private func heart(_ beats: Double?) -> Shown {
        Shown(text: beats.map(RunFormat.whole) ?? "-", unit: "bpm", spoken: "beats per minute")
    }
}

/// The distance with the time or the grade of the selected point: on one line, or on a line for each value.
struct DockPlace: View {
    let parts: [String]
    let isStacked: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if isStacked {
                ForEach(parts, id: \.self) { Text($0) }
            } else {
                Text(parts.joined(separator: ", ")).lineLimit(1)
            }
        }
        .scaledFont(15)
        .foregroundStyle(MapChrome.muted)
    }
}

extension RouteTrack {
    /// The pace at each sample in seconds per kilometer, from the mean speed over ten seconds. A stop has no pace.
    var paces: [Double?] {
        mean(speedMps).map { speed in speed.flatMap { $0 > RouteLensBands.standstillMps ? 1000 / $0 : nil } }
    }
}

/// The geometry of a lane in the docked scrubber: the base line, and the reach of its ticks to both sides.
enum DockLane {
    static let base: CGFloat = 56
    static let tick: CGFloat = 4
    static let line: ClosedRange<CGFloat> = 10...46

    /// Draws the base line with a tick at each whole kilometer or mile.
    static func drawBase(_ context: GraphicsContext, width: CGFloat, track: RouteTrack, unit: DistanceUnitChoice) {
        var path = Path()
        path.addLines([CGPoint(x: 0, y: base), CGPoint(x: width, y: base)])
        for mark in 1...max(1, Int(track.lengthM / unit.meters)) where Double(mark) * unit.meters < track.lengthM {
            let x = Double(mark) * unit.meters / track.lengthM * width
            path.addLines([CGPoint(x: x, y: base - tick), CGPoint(x: x, y: base + tick)])
        }
        context.stroke(path, with: .color(MapChrome.tick), lineWidth: 1)
    }
}

/// One measure of a run over the distance.
private struct LaneChart: View {
    let track: RouteTrack
    let lane: DockedScrubber.Lane
    let scrub: MapScrub
    let unit: DistanceUnitChoice

    @State private var values = Memo<Key, [Double?]>()

    private struct Key: Equatable {
        let track: RouteTrack
        let lane: DockedScrubber.Lane
    }

    private static let bucketCount = 160

    var body: some View {
        let values = values.value(for: Key(track: track, lane: lane)) { track.buckets(column, count: Self.bucketCount) }
        let domain = Self.domain(values)
        Canvas { context, size in
            DockLane.drawBase(context, width: size.width, track: track, unit: unit)
            var path = Path()
            var last: CGPoint?
            for (index, value) in values.enumerated() {
                guard let value else { continue }
                let place = CGPoint(x: (CGFloat(index) + 0.5) / CGFloat(values.count) * size.width, y: Self.height(value, in: domain))
                if last == nil { path.move(to: place) } else { path.addLine(to: place) }
                last = place
            }
            context.stroke(path, with: .color(colour), style: StrokeStyle(lineWidth: 1.8, lineJoin: .round))
        }
        .overlay {
            ScrubRule(track: track, scrub: scrub, size: .dock, bottom: DockLane.base) { index in
                // The dot stands on the drawn line, which is a mean over a part of the run.
                let bucket = min(values.count - 1, Int(track.distanceM[index] / track.lengthM * Double(values.count)))
                return values[bucket].map { Self.height($0, in: domain) }
            }
        }
    }

    private var column: [Double?] {
        switch lane {
        case .power: track.powerW
        case .pace: track.mean(track.speedMps)
        case .heart: track.heartRateBpm
        case .elevation: track.elevationM
        }
    }

    private var colour: Color {
        switch lane {
        case .power, .elevation: MapChrome.power
        case .pace: Tokens.Colour.ochre
        case .heart: MapChrome.heart
        }
    }

    private static func domain(_ values: [Double?]) -> ClosedRange<Double> {
        let known = values.compactMap { $0 }
        return (known.min() ?? 0)...(known.max() ?? 0)
    }

    private static func height(_ value: Double, in domain: ClosedRange<Double>) -> CGFloat {
        let span = domain.upperBound - domain.lowerBound
        let share = span > 0 ? (value - domain.lowerBound) / span : 0.5
        return DockLane.line.upperBound - share * (DockLane.line.upperBound - DockLane.line.lowerBound)
    }
}

/// The rule and the dot of the selected point over a lane with a distance axis. Only this view draws again during a scrub.
struct ScrubRule: View {
    let track: RouteTrack
    let scrub: MapScrub
    let size: ScrubDot.Size
    /// The end of the rule under the top of the lane.
    let bottom: CGFloat
    /// The height of the dot at a sample, or `nil` where the lane has no value.
    let height: (Int) -> CGFloat?

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        if let index = scrub.index(in: track), track.lengthM > 0 {
            let theme = MapScheme(colorScheme).theme
            GeometryReader { geometry in
                let x = track.distanceM[index] / track.lengthM * geometry.size.width
                Rectangle()
                    .fill(Color(hex: theme.puckCore))
                    .frame(width: size == .card ? 1.2 : 1.5, height: bottom)
                    .position(x: x, y: bottom / 2)
                if let y = height(index) { ScrubDot(theme: theme, size: size).position(x: x, y: y) }
            }
            .allowsHitTesting(false)
        }
    }
}
