import Foundation

/// The scale bar of a map: a round ground distance, its width on the screen and its text.
///
/// `scaleBar` in `apps/web/src/app/map/mapControls.ts` uses the same rounding, so both clients show the same distance.
public struct MapScaleBar: Hashable, Sendable {
    /// The width of the bar in points.
    public let widthPt: Double
    /// The distance with its unit, for example `200 m`, `2 km`, `500 ft` or `2 mi`.
    public let text: String

    /// The greatest width of a bar, in points.
    public static let greatestWidthPt = 80.0

    /// Makes the longest bar with a length of 1, 2 or 5 times a power of 10 that fits in `greatestWidthPt`.
    ///
    /// Returns `nil` for a scale that is not a positive number.
    public init?(metersPerPoint: Double, unit: DistanceUnitChoice) {
        guard metersPerPoint.isFinite, metersPerPoint > 0 else { return nil }
        let widest = metersPerPoint * Self.greatestWidthPt
        let isLong = widest >= unit.meters
        let (symbol, meters) = isLong ? (unit.symbol, unit.meters) : unit == .km ? ("m", 1) : ("ft", 0.3048)
        let target = widest / meters
        let power = pow(10, log10(target).rounded(.down))
        let step: Double = target / power >= 5 ? 5 : target / power >= 2 ? 2 : 1
        let length = step * power
        widthPt = length * meters / metersPerPoint
        text = "\(RunFormat.fixed(length, digits: length < 1 ? 1 : 0)) \(symbol)"
    }
}
