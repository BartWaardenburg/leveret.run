import LeveretCore
import SwiftUI

extension DynamicTypeSize {
    /// The text size in the terms of `PhoneTypeScale`.
    var phoneTextSize: PhoneTypeScale.TextSize {
        switch self {
        case .xSmall: .xSmall
        case .small: .small
        case .medium: .medium
        case .large: .large
        case .xLarge: .xLarge
        case .xxLarge: .xxLarge
        case .xxxLarge: .xxxLarge
        case .accessibility1: .accessibility1
        case .accessibility2: .accessibility2
        case .accessibility3: .accessibility3
        case .accessibility4: .accessibility4
        case .accessibility5: .accessibility5
        @unknown default: .accessibility5
        }
    }

    /// The layout of a row with `columnCount` value columns at this text size.
    func rowLayout(columnCount: Int) -> PhoneTypeScale.RowLayout {
        PhoneTypeScale.rowLayout(columnCount: columnCount, size: phoneTextSize)
    }
}

extension EnvironmentValues {
    /// The layout that a `CompareGrid` or a `ColumnGroup` chose for its rows from the width that is available.
    ///
    /// The value is `nil` outside such a container: a row then chooses its own layout.
    @Entry var fittedRowLayout: PhoneTypeScale.RowLayout?
}

/// The layout of a row: stacked when the text size or the available width needs it, otherwise in columns.
private func resolvedLayout(
    _ typeSize: DynamicTypeSize,
    columnCount: Int,
    fitted: PhoneTypeScale.RowLayout?
) -> PhoneTypeScale.RowLayout {
    if typeSize.rowLayout(columnCount: columnCount) == .stacked { return .stacked }
    return fitted ?? .columns
}

/// Puts the same rows in columns when all of them fit the available width, and stacks all of them when one row does not fit.
///
/// The first layout of `ViewThatFits` that fits wins, so the columns never truncate a value.
private struct FittedRows<Columns: View, Stacked: View>: View {
    @ViewBuilder let columns: Columns
    @ViewBuilder let stacked: Stacked

    var body: some View {
        ViewThatFits(in: .horizontal) {
            columns.environment(\.fittedRowLayout, .columns)
            stacked.environment(\.fittedRowLayout, .stacked)
        }
    }
}

/// The header line of a comparison: the name of the first column and the value columns.
///
/// Put it with `CompareRow` views in one `CompareGrid`, so each value stands under its own header.
/// When the rows stack, each value carries its own column name and the header is hidden.
struct CompareHeader: View {
    let name: String
    let columns: [String]

    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.fittedRowLayout) private var fitted

    var body: some View {
        if resolvedLayout(typeSize, columnCount: columns.count, fitted: fitted) == .columns {
            GridRow {
                ColumnLabel(text: name)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .gridColumnAlignment(.leading)
                    .accessibilityHidden(true)
                ForEach(columns, id: \.self) { ColumnLabel(text: $0).accessibilityHidden(true) }
            }
        }
    }
}

/// One compared measure: its name with the unit, and one value for each column.
///
/// When all rows fit, the values stand in aligned columns. Otherwise, and at the accessibility sizes, the row stacks:
/// the name on its own line, then one line for each column with the column name and the value.
struct CompareRow: View {
    let name: String
    let columns: [String]
    let values: [String]
    /// The column that the runner reads first, such as the value after a change.
    var strongColumn: Int?

    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.fittedRowLayout) private var fitted

    var body: some View {
        if resolvedLayout(typeSize, columnCount: columns.count, fitted: fitted) == .columns {
            GridRow {
                Text(name)
                    .scaledFont(15)
                    .foregroundStyle(Tokens.Colour.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityLabel(spoken)
                ForEach(Array(values.enumerated()), id: \.offset) { index, value in
                    valueText(index, value)
                        .scaledFont(15)
                        .lineLimit(1)
                        .fixedSize()
                        .accessibilityHidden(true)
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 4) {
                Text(name)
                    .fontWeight(.semibold)
                    .foregroundStyle(Tokens.Colour.ink)
                    .fixedSize(horizontal: false, vertical: true)
                ForEach(Array(zip(columns, values).enumerated()), id: \.offset) { index, pair in
                    LabelledValue(label: pair.0) { valueText(index, pair.1) }
                }
            }
            .scaledFont(15)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 2)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(spoken)
        }
    }

    private func valueText(_ index: Int, _ value: String) -> some View {
        Text(value)
            .fontWeight(index == strongColumn ? .semibold : .regular)
            .foregroundStyle(index == strongColumn ? Tokens.Colour.ink : Tokens.Colour.muted)
    }

    /// The row for VoiceOver, for example `Load, Before 400, After 120, Change −280`. An estimate reads as "estimated".
    private var spoken: String {
        ([name] + zip(columns, values).map { "\($0) \(LoadValue.spoken($1))" }).joined(separator: ", ")
    }
}

/// A grid of comparison rows with the spacing of the phone cards.
///
/// The rows stand in columns when all of them fit the width. Otherwise all rows stack.
struct CompareGrid<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        FittedRows {
            Grid(alignment: .trailing, horizontalSpacing: 14, verticalSpacing: 8) { content }
        } stacked: {
            VStack(alignment: .leading, spacing: 8) { content }
        }
    }
}

/// The header of one column: a short name in sentence case with its unit, such as `Pace /km`.
struct ColumnLabel: View {
    let text: String

    var body: some View {
        Text(text)
            .scaledFont(12, weight: .medium)
            .foregroundStyle(Tokens.Colour.muted)
            .lineLimit(1)
    }
}

/// A column name and its value on one line. The value moves under the name when one line is too narrow.
///
/// A value never breaks inside itself, so a time such as `1:32:10` stays whole.
struct LabelledValue<Value: View>: View {
    let label: String
    @ViewBuilder let value: Value

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline) {
                Text(label).foregroundStyle(Tokens.Colour.muted).fixedSize()
                Spacer(minLength: 12)
                value.lineLimit(1).fixedSize()
            }
            VStack(alignment: .leading, spacing: 0) {
                Text(label).foregroundStyle(Tokens.Colour.muted).fixedSize(horizontal: false, vertical: true)
                value.lineLimit(1).minimumScaleFactor(0.75).frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
    }
}

/// The layout values of `EqualColumns`.
enum EqualColumnsLayout {
    static let spacing: CGFloat = 8
}

/// Columns of equal width for the rows of a list, where each row is its own link and cannot share a `Grid`.
///
/// The values stack, each on its own line after the name of its column from `labels`, at the accessibility sizes
/// and when the widest value does not fit its column. Put the rows in a `ColumnGroup` so that all rows and
/// their `EqualColumnHeaders` change layout together.
struct EqualColumns<Cell: View>: View {
    let texts: [String]
    var labels: [String] = []
    @ViewBuilder let cell: (Int, String) -> Cell

    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.fittedRowLayout) private var fitted

    var body: some View {
        let canStack = labels.count == texts.count
        if !canStack {
            columns
        } else if typeSize.rowLayout(columnCount: texts.count) == .stacked {
            stacked
        } else if let fitted {
            if fitted == .columns { columns } else { stacked }
        } else {
            ViewThatFits(in: .horizontal) {
                columns
                stacked
            }
        }
    }

    private var columns: some View {
        EqualWidthLayout(spacing: EqualColumnsLayout.spacing) {
            ForEach(Array(texts.enumerated()), id: \.offset) { index, text in
                cell(index, text).lineLimit(1)
            }
        }
    }

    private var stacked: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(Array(texts.enumerated()), id: \.offset) { index, text in
                LabelledValue(label: labels[index]) { cell(index, text) }
                    .scaledFont(13)
            }
        }
    }
}

/// Places its views side by side in columns of one width, each view at the trailing edge of its column.
///
/// The ideal width is the widest ideal view times the number of columns, so `ViewThatFits` chooses this layout
/// only when each view fits its column without truncation. With a known width the columns share that width.
private struct EqualWidthLayout: Layout {
    let spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard !subviews.isEmpty else { return .zero }
        let ideals = subviews.map { $0.sizeThatFits(.unspecified) }
        let gaps = spacing * CGFloat(subviews.count - 1)
        let idealWidth = (ideals.map(\.width).max() ?? 0) * CGFloat(subviews.count) + gaps
        let width = proposal.width.map { $0.isFinite ? $0 : idealWidth } ?? idealWidth
        let column = max(0, (width - gaps) / CGFloat(subviews.count))
        let height = subviews.map { $0.sizeThatFits(ProposedViewSize(width: column, height: nil)).height }.max() ?? 0
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard !subviews.isEmpty else { return }
        let column = max(0, (bounds.width - spacing * CGFloat(subviews.count - 1)) / CGFloat(subviews.count))
        for (index, subview) in subviews.enumerated() {
            let trailing = bounds.minX + CGFloat(index + 1) * column + CGFloat(index) * spacing
            subview.place(
                at: CGPoint(x: trailing, y: bounds.minY),
                anchor: .topTrailing,
                proposal: ProposedViewSize(width: column, height: nil)
            )
        }
    }
}

/// The column headers over a list of `EqualColumns` rows. The headers hide when the rows stack.
struct EqualColumnHeaders: View {
    let labels: [String]

    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.fittedRowLayout) private var fitted

    var body: some View {
        if resolvedLayout(typeSize, columnCount: labels.count, fitted: fitted) == .columns {
            EqualColumns(texts: labels) { _, text in ColumnLabel(text: text) }
                .accessibilityHidden(true)
        }
    }
}

/// A list of `EqualColumns` rows with their `EqualColumnHeaders`.
///
/// All rows keep their columns when every row fits the width. When one row does not fit, all rows stack
/// and the headers hide.
struct ColumnGroup<Content: View>: View {
    var spacing: CGFloat = 10
    @ViewBuilder let content: Content

    var body: some View {
        FittedRows {
            VStack(alignment: .leading, spacing: spacing) { content }
        } stacked: {
            VStack(alignment: .leading, spacing: spacing) { content }
        }
    }
}

/// Short facts about one thing, with space between them. The facts stack when one line is too narrow.
struct FactLine: View {
    let facts: [String]

    init(_ facts: String...) { self.init(facts) }

    init(_ facts: [String]) { self.facts = facts }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                ForEach(facts, id: \.self) { Text($0).lineLimit(1) }
            }
            VStack(alignment: .leading, spacing: 2) {
                ForEach(facts, id: \.self) { Text($0).fixedSize(horizontal: false, vertical: true) }
            }
        }
        .accessibilityElement(children: .combine)
    }
}
