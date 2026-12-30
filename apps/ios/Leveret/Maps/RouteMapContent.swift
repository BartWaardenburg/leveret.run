import LeveretCore
import SwiftUI

/// What the map of a run or a saved route shows, in its card and in the sheet.
struct RouteMapContent: Hashable {
    enum Subject: Hashable {
        case run(RunRecord, steps: [RunStepResult], scale: PowerScale)
        case route
    }

    let title: String
    let subject: Subject
    let track: RouteTrack
    /// The planned route, as a pale line under the route.
    let planned: [GeoPoint]
    /// The lenses with data, in the order of the picker.
    let lenses: [RouteLensBands]

    /// The map of a run. `zoneBoundariesPct` are the power zones of the settings.
    init(run: RunRecord, track: RouteTrack, planned: [GeoPoint], steps: [RunStepResult], scale: PowerScale, zoneBoundariesPct: [Double]) {
        title = run.displayTitle
        subject = .run(run, steps: steps, scale: scale)
        self.track = track
        self.planned = planned
        lenses = [
            RouteLensBands.target(MapRouteTone.tones(elapsedSec: track.elapsedSec, steps: steps)),
            RouteLensBands.power(track, cpWatts: run.cpWatts, zoneBoundariesPct: zoneBoundariesPct),
            RouteLensBands.pace(track), RouteLensBands.heartRate(track), RouteLensBands.grade(track),
        ].compactMap(\.self)
    }

    init(route: RouteRecord) {
        title = route.name
        subject = .route
        track = route.track
        planned = []
        lenses = [RouteLensBands.grade(track)].compactMap(\.self)
    }

    /// The lens of the card: the target of a run and the grade of a route. Without it, the route has one tone.
    var cardLens: RouteLens? {
        lens(subject == .route ? .grade : .target)
    }

    /// The first lens of the sheet: the lens of the card, else the pace, else the first one with data.
    var firstLens: RouteLens? { cardLens ?? lens(.pace) ?? lenses.first?.lens }

    private func lens(_ lens: RouteLens) -> RouteLens? { bands(of: lens)?.lens }

    func bands(of lens: RouteLens?) -> RouteLensBands? { lenses.first { $0.lens == lens } }

    /// The route line in the colours of `lens`, or in one tone for `nil`.
    func line(_ lens: RouteLens?, theme: DesignTokens.Map.Theme) -> RouteLine {
        guard let bands = bands(of: lens) else {
            return RouteLine(points: track.line, tones: subject == .route ? [] : track.line.map { _ in .run })
        }
        let (tones, colours) = (bands.tones, bands.colours(in: theme))
        return RouteLine(points: track.line, tones: track.lineIndices.map { tones[$0] }, colours: track.lineIndices.map { colours[$0] })
    }
}

/// The route line of a map: its points, and the tone and the colour at each point.
struct RouteLine: Hashable {
    var points: [GeoPoint] = []
    var tones: [MapRouteTone] = []
    /// The colour at each point as `0xRRGGBB`. Without colours, each tone has its own.
    var colours: [UInt32] = []
}
