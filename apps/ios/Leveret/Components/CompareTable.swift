import SwiftUI

/// The header line of a comparison: the name of the first column and the value columns.
///
/// Put it with `CompareRow` views in one `Grid`, so each value stands under its own header.
struct CompareHeader: View {
    let name: String
    let columns: [String]

    var body: some View {
        GridRow {
            ColumnLabel(text: name)
                .frame(maxWidth: .infinity, alignment: .leading)
                .gridColumnAlignment(.leading)
            ForEach(columns, id: \.self) { ColumnLabel(text: $0) }
        }
        .accessibilityHidden(true)
    }
}

/// One compared measure: its name with the unit, and one value for each column.
struct CompareRow: View {
    let name: String
    let columns: [String]
    let values: [String]
    /// The column that the runner reads first, such as the value after a change.
    var strongColumn: Int?

    var body: some View {
        GridRow {
            Text(name)
                .foregroundStyle(Tokens.Colour.ink)
                .accessibilityLabel(spoken)
            ForEach(Array(values.enumerated()), id: \.offset) { index, value in
                Text(value)
                    .fontWeight(index == strongColumn ? .semibold : .regular)
                    .foregroundStyle(index == strongColumn ? Tokens.Colour.ink : Tokens.Colour.muted)
                    .accessibilityHidden(true)
            }
        }
        .font(.system(size: 15).monospacedDigit())
        .lineLimit(1)
        .minimumScaleFactor(0.8)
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

/// The header of one column, in small capitals.
struct ColumnLabel: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.system(size: 11, weight: .medium))
            .textCase(.uppercase)
            .foregroundStyle(Tokens.Colour.muted)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
    }
}

/// Columns of equal width for the rows of a list, where each row is its own link and cannot share a `Grid`.
struct EqualColumns<Cell: View>: View {
    let texts: [String]
    @ViewBuilder let cell: (Int, String) -> Cell

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            ForEach(Array(texts.enumerated()), id: \.offset) { index, text in
                cell(index, text).frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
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
            HStack(spacing: 12) { texts }
            VStack(alignment: .leading, spacing: 2) { texts }
        }
        .accessibilityElement(children: .combine)
    }

    private var texts: some View {
        ForEach(facts, id: \.self) { Text($0).lineLimit(1) }
    }
}
