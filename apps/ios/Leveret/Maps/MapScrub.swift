import LeveretCore
import Observation
import SwiftUI

/// The sample that the runner selected on a map, a chart or an elevation strip.
///
/// Only small views read `index`, so a drag draws the marks again and not the chart or the route.
@MainActor
@Observable
final class MapScrub {
    /// An index in the `RouteTrack` of the screen, or `nil` without a selected point.
    var index: Int?

    /// The selected sample of `track`. After a trim, an old index can be past its end.
    func index(in track: RouteTrack) -> Int? {
        index.flatMap { $0 < track.count ? $0 : nil }
    }
}

/// A value that is expensive to make from `Key`. It stays until the key changes.
@MainActor
final class Memo<Key: Equatable, Value> {
    private var held: (key: Key, value: Value)?

    func value(for key: Key, make: () -> Value) -> Value {
        if let held, held.key == key { return held.value }
        let value = make()
        held = (key, value)
        return value
    }
}

/// The haptics of a scrub: a tick at each whole kilometer or mile, and a light impact at each step boundary.
struct ScrubHaptics: View {
    let scrub: MapScrub
    let track: RouteTrack
    let unit: DistanceUnitChoice
    var steps: [RunStepResult] = []

    var body: some View {
        let index = scrub.index(in: track)
        Color.clear
            .sensoryFeedback(.selection, trigger: index.map { ScrubMarks.wholeUnits(track, at: $0, unit: unit) }) { $0 != nil && $1 != nil }
            .sensoryFeedback(.impact(weight: .light), trigger: index.flatMap { ScrubMarks.step(track, at: $0, steps: steps) }) { $0 != nil && $1 != nil }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

/// The places on a track that a scrub marks.
enum ScrubMarks {
    /// The whole kilometers or miles before the sample.
    static func wholeUnits(_ track: RouteTrack, at index: Int, unit: DistanceUnitChoice) -> Int {
        Int(track.distanceM[index] / unit.meters)
    }

    /// The position in `steps` of the step at the sample, or `nil` for a run without steps.
    static func step(_ track: RouteTrack, at index: Int, steps: [RunStepResult]) -> Int? {
        guard track.elapsedSec.indices.contains(index), !steps.isEmpty else { return nil }
        return steps.lastIndex { Double($0.startedAtSec) <= track.elapsedSec[index] } ?? 0
    }
}

extension View {
    /// Lets VoiceOver move the selected point with a swipe up or down, by a twentieth of the distance.
    func scrubAdjustable(_ scrub: MapScrub, track: RouteTrack) -> some View {
        accessibilityAdjustableAction { direction in
            let step = direction == .increment ? track.lengthM / 20 : -track.lengthM / 20
            let from = scrub.index(in: track).map { track.distanceM[$0] } ?? 0
            scrub.index = track.index(nearestDistance: from + step)
        }
    }
}

/// The dot of the selected point on a chart line.
struct ScrubDot: View {
    /// The sizes of the dot in a card and in the docked scrubber.
    enum Size { case card, dock }

    let theme: DesignTokens.Map.Theme
    var size = Size.card

    var body: some View {
        let isCard = size == .card
        ZStack {
            Circle()
                .fill(Color(hex: isCard ? theme.puckHalo : theme.puckCore).opacity(isCard ? 0.45 : 0.3))
                .frame(width: isCard ? 14 : 16, height: isCard ? 14 : 16)
            Circle()
                .fill(Color(hex: theme.puckCore))
                .stroke(Color(hex: theme.puckRing), lineWidth: 1.5)
                .frame(width: isCard ? 8 : 9, height: isCard ? 8 : 9)
        }
    }
}

/// The sizes of the scrub puck on a map.
enum PuckStyle {
    static let halo: CGFloat = 30
    static let ring: CGFloat = 16
    static let core: CGFloat = 9
}
