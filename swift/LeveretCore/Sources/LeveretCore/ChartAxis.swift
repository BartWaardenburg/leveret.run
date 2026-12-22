import Foundation

/// The labels of a chart axis that fit next to each other.
public enum AxisLabels {
    /// Where a label stands relative to its tick.
    public enum Anchor: Hashable, Sendable {
        /// The label starts at the tick.
        case leading
        /// The label ends at the tick, because it does not fit between the tick and the end of the plot.
        case trailing
    }

    /// One label that the axis shows: its index in the input and its anchor.
    public struct Placement: Hashable, Sendable {
        public let index: Int
        public let anchor: Anchor
    }

    /// Returns the labels that fit in the plot without overlap, in the input order.
    ///
    /// `widths` holds the width of each label, and `positions` its place from 0 to 1 along the axis in ascending order.
    /// The first and the last label win over the labels between them. A label never crosses an end of the plot.
    public static func fitting(
        widths: [Double], positions: [Double], plotWidth: Double, spacing: Double = 10
    ) -> [Placement] {
        guard widths.count == positions.count, let last = widths.indices.last, plotWidth > 0 else { return [] }

        func span(_ index: Int) -> (anchor: Anchor, start: Double, end: Double) {
            let width = widths[index]
            let tick = positions[index] * plotWidth
            return tick + width > plotWidth ? (.trailing, tick - width, tick) : (.leading, tick, tick + width)
        }

        let first = span(0)
        var placed = [Placement(index: 0, anchor: first.anchor)]
        guard last > 0 else { return placed }
        let final = span(last)
        guard final.start >= first.end + spacing else { return placed }
        var end = first.end
        for index in 1..<last {
            let label = span(index)
            guard label.start >= end + spacing, label.end + spacing <= final.start else { continue }
            placed.append(Placement(index: index, anchor: label.anchor))
            end = label.end
        }
        placed.append(Placement(index: last, anchor: final.anchor))
        return placed
    }
}

/// One horizontal lane of a chart with its own scale, for example the heart rate under the power.
///
/// The chart has one vertical axis from 0 to 1. Each lane maps its values to its own part of that axis,
/// so each measure keeps its own unit and its own axis values.
public struct ChartLane: Hashable, Sendable {
    /// The part of the plot height that the lane uses, from 0 at the bottom to 1 at the top.
    public let band: ClosedRange<Double>
    /// The values at the bottom and at the top of the lane.
    public let domain: ClosedRange<Double>
    /// The axis values of the lane, in ascending order. A lane has at least 2, so the runner can read the scale.
    public let ticks: [Double]

    /// Makes a lane that holds `values`, with at least `minimumTicks` round axis values.
    ///
    /// `floor` fixes the bottom of the lane, for example 0 for power. Returns `nil` without a finite value.
    public init?(values: [Double], band: ClosedRange<Double>, floor: Double? = nil, minimumTicks: Int = 2) {
        let valid = values.filter(\.isFinite)
        guard let least = valid.min(), let greatest = valid.max() else { return nil }
        let margin = max((greatest - (floor ?? least)) * 0.05, 5)
        self.band = band
        domain = (floor.map { min($0, least) } ?? least - margin)...(greatest + margin)
        ticks = AxisTicks.round(in: domain, minimumCount: max(2, minimumTicks))
    }

    /// Returns the place of `value` on the shared axis from 0 to 1.
    public func position(_ value: Double) -> Double {
        let share = (value - domain.lowerBound) / (domain.upperBound - domain.lowerBound)
        return band.lowerBound + min(1, max(0, share)) * (band.upperBound - band.lowerBound)
    }
}

/// Round values for an axis.
public enum AxisTicks {
    private static let steps: [Double] = [1000, 500, 200, 100, 50, 20, 10, 5, 2, 1]

    /// Returns the multiples of the largest round step that gives at least `minimumCount` values in `range`.
    public static func round(in range: ClosedRange<Double>, minimumCount: Int) -> [Double] {
        for step in steps {
            let first = Int((range.lowerBound / step).rounded(.up))
            let last = Int((range.upperBound / step).rounded(.down))
            if last - first + 1 >= max(1, minimumCount) { return (first...last).map { Double($0) * step } }
        }
        return [range.lowerBound, range.upperBound]
    }

    /// Returns the most round values, at most `greatestCount`, whose labels all fit next to each other.
    ///
    /// The values keep one step, so equal distances on a linear axis have equal numbers. `width` gives the width
    /// of the label of a value. Returns the first value when no 2 labels fit.
    public static func fitting(
        in range: ClosedRange<Double>, greatestCount: Int = 7, plotWidth: Double, width: (Double) -> Double
    ) -> [(value: Double, anchor: AxisLabels.Anchor)] {
        let length = range.upperBound - range.lowerBound
        guard length > 0 else { return [] }
        for step in steps.reversed() {
            let first = Int((range.lowerBound / step).rounded(.up))
            let last = Int((range.upperBound / step).rounded(.down))
            guard last > first, last - first < greatestCount else { continue }
            let values = (first...last).map { Double($0) * step }
            let labels = AxisLabels.fitting(
                widths: values.map(width), positions: values.map { ($0 - range.lowerBound) / length }, plotWidth: plotWidth
            )
            if labels.count == values.count { return labels.map { (values[$0.index], $0.anchor) } }
        }
        return plotWidth > 0 ? [(range.lowerBound, .leading)] : []
    }
}
