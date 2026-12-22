import Foundation

/// The rules that scale the iPhone text with the text size that the runner sets in iOS.
///
/// Each design size, such as 15 pt, scales with the iOS text style whose default size is nearest.
/// A row of compared values keeps its columns at the standard sizes and stacks at the accessibility sizes.
public enum PhoneTypeScale {
    /// The iOS text styles, with the default size at the Large text size.
    public enum TextStyle: String, CaseIterable, Sendable {
        case largeTitle
        case title
        case title2
        case title3
        case body
        case callout
        case subheadline
        case footnote
        case caption
        case caption2

        /// The size in points at the default text size (Large).
        public var defaultPointSize: Double {
            switch self {
            case .largeTitle: 34
            case .title: 28
            case .title2: 22
            case .title3: 20
            case .body: 17
            case .callout: 16
            case .subheadline: 15
            case .footnote: 13
            case .caption: 12
            case .caption2: 11
            }
        }
    }

    /// The text sizes of iOS, from the smallest standard size to the largest accessibility size.
    public enum TextSize: Int, CaseIterable, Comparable, Sendable {
        case xSmall
        case small
        case medium
        case large
        case xLarge
        case xxLarge
        case xxxLarge
        case accessibility1
        case accessibility2
        case accessibility3
        case accessibility4
        case accessibility5

        /// `true` for the 5 accessibility sizes.
        public var isAccessibilitySize: Bool { self >= .accessibility1 }

        public static func < (lhs: TextSize, rhs: TextSize) -> Bool { lhs.rawValue < rhs.rawValue }
    }

    /// How a row of compared values shows its values.
    public enum RowLayout: Sendable {
        /// One value per column, the columns aligned over all rows.
        case columns
        /// One value per line under the name, each value with the name of its column.
        case stacked
    }

    /// Returns the text style that scales a design size: the style whose default size is nearest.
    ///
    /// When two styles are equally near, the smaller style wins, so the text does not grow faster than its neighbours.
    public static func textStyle(forPointSize pointSize: Double) -> TextStyle {
        let styles = TextStyle.allCases.sorted { $0.defaultPointSize < $1.defaultPointSize }
        var best = styles[0]
        for style in styles where abs(style.defaultPointSize - pointSize) < abs(best.defaultPointSize - pointSize) {
            best = style
        }
        return best
    }

    /// Returns the layout of a row with `columnCount` value columns at the text size `size`.
    ///
    /// A row with one value keeps its column at each size: the name and one number fit on one line.
    /// The accessibility sizes stack a row of 2 or more values. The largest standard size stacks a row of 5 or more
    /// values, because 5 numbers of that size do not fit next to a name on an iPhone in portrait.
    public static func rowLayout(columnCount: Int, size: TextSize) -> RowLayout {
        if columnCount <= 1 { return .columns }
        if size.isAccessibilitySize { return .stacked }
        if size == .xxxLarge, columnCount >= 5 { return .stacked }
        return .columns
    }

    /// Returns the one layout for a list of rows with equal columns and for its header.
    ///
    /// Each row of a list is its own view and cannot see the other rows, so the list decides once for all of them.
    /// The rows stack when `widestText`, the width of the widest column name or value, does not fit its column.
    public static func listLayout(
        widestText: Double, columnCount: Int, availableWidth: Double, spacing: Double, size: TextSize
    ) -> RowLayout {
        guard rowLayout(columnCount: columnCount, size: size) == .columns, columnCount > 0 else { return .stacked }
        let column = (availableWidth - spacing * Double(columnCount - 1)) / Double(columnCount)
        return widestText <= column ? .columns : .stacked
    }
}
