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

/// The header line of a comparison: the name of the first column and the value columns.
///
/// Put it with `CompareRow` views in one `CompareGrid`, so each value stands under its own header.
/// When the rows stack at a large text size, each value carries its own column name and the header is hidden.
struct CompareHeader: View {
    let name: String
    let columns: [String]

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if typeSize.rowLayout(columnCount: columns.count) == .columns {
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
/// At the standard text sizes the values stand in aligned columns. At the accessibility sizes the row stacks:
/// the name on its own line, then one line for each column with the column name and the value.
struct CompareRow: View {
    let name: String
    let columns: [String]
    let values: [String]
    /// The column that the runner reads first, such as the value after a change.
    var strongColumn: Int?

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if typeSize.rowLayout(columnCount: columns.count) == .columns {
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
                        .accessibilityHidden(true)
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 4) {
                Text(name)
                    .fontWeight(.semibold)
                    .foregroundStyle(Tokens.Colour.ink)
                ForEach(Array(zip(columns, values).enumerated()), id: \.offset) { index, pair in
                    HStack(alignment: .firstTextBaseline) {
                        Text(pair.0).foregroundStyle(Tokens.Colour.muted)
                        Spacer(minLength: 12)
                        valueText(index, pair.1)
                    }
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

    /// The row for VoiceOver, for example `Load, Before 400, After 120, Change −280`.
    private var spoken: String {
        ([name] + zip(columns, values).map { "\($0) \($1)" }).joined(separator: ", ")
    }
}

/// A grid of comparison rows with the spacing of the phone cards.
struct CompareGrid<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        Grid(alignment: .trailing, horizontalSpacing: 14, verticalSpacing: 8) { content }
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

/// Columns of equal width for the rows of a list, where each row is its own link and cannot share a `Grid`.
///
/// At the accessibility sizes the values stack, each on its own line after the name of its column from `labels`.
struct EqualColumns<Cell: View>: View {
    let texts: [String]
    var labels: [String] = []
    @ViewBuilder let cell: (Int, String) -> Cell

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if typeSize.rowLayout(columnCount: texts.count) == .stacked, labels.count == texts.count {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(Array(texts.enumerated()), id: \.offset) { index, text in
                    HStack(alignment: .firstTextBaseline) {
                        Text(labels[index]).scaledFont(13).foregroundStyle(Tokens.Colour.muted)
                        Spacer(minLength: 12)
                        cell(index, text)
                    }
                }
            }
        } else {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                ForEach(Array(texts.enumerated()), id: \.offset) { index, text in
                    cell(index, text).frame(maxWidth: .infinity, alignment: .trailing)
                }
            }
            .lineLimit(1)
        }
    }
}

/// The column headers over a list of `EqualColumns` rows. The headers hide when the rows stack.
struct EqualColumnHeaders: View {
    let labels: [String]

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if typeSize.rowLayout(columnCount: labels.count) == .columns {
            EqualColumns(texts: labels) { _, text in ColumnLabel(text: text) }
                .accessibilityHidden(true)
        }
    }
}

/// Short facts about one thing, with space between them. The facts stack when one line is too narrow.
struct FactLine: View {
    let facts: [String]

    init(_ facts: String...) {
        self.facts = facts
    }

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
