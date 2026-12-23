import LeveretCore
import SwiftUI

/// The values of the runner next to the values of another device, for a form whose save had a conflict.
struct ConflictSection: View {
    struct Row: Identifiable {
        let name: String
        let mine: String
        let newer: String
        /// `true` for text of any length. It wraps under its name.
        var isText = false
        var id: String { name }
    }

    /// The identifier of the first row, for `revealsConflict(_:)`.
    static let anchor = "conflict"

    let rows: [Row]

    var body: some View {
        Section {
            ProblemLabel(PhoneAPIError.conflict.message).id(Self.anchor)
            let values = rows.filter { !$0.isText }
            if !values.isEmpty {
                CompareGrid {
                    CompareHeader(name: "Measure", columns: Self.columns)
                    ForEach(values) { CompareRow(name: $0.name, columns: Self.columns, values: [$0.mine, $0.newer], strongColumn: 0) }
                }
                .padding(.vertical, 4)
            }
            ForEach(rows.filter(\.isText)) { row in
                VStack(alignment: .leading, spacing: 6) {
                    Text(row.name).scaledFont(15).foregroundStyle(Tokens.Colour.ink)
                    text(Self.columns[0], row.mine, colour: Tokens.Colour.ink)
                    text(Self.columns[1], row.newer, colour: Tokens.Colour.muted)
                }
                .padding(.vertical, 4)
            }
        }
    }

    private func text(_ column: String, _ value: String, colour: Color) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ColumnLabel(text: column)
            Text(value).scaledFont(15).foregroundStyle(colour).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }

    private static let columns = ["Yours", "Newer"]
}

/// A short problem in a form.
struct ProblemLabel: View {
    let text: String

    init(_ text: String) { self.text = text }

    var body: some View {
        Label(text, systemImage: "exclamationmark.triangle")
            .scaledFont(15)
            .foregroundStyle(Tokens.Colour.deepHeather)
    }
}

/// The number of stored items that the server could not read, on the screen that lacks them. Nothing for zero items.
struct UnreadableNotice: View {
    let item: UnreadableItem
    let count: Int

    init(_ item: UnreadableItem, _ count: Int) { (self.item, self.count) = (item, count) }

    init(_ item: UnreadableItem, _ ids: [String]?) { self.init(item, ids?.count ?? 0) }

    var body: some View {
        if let notice = item.notice(count) {
            Label(notice, systemImage: "exclamationmark.triangle")
                .scaledFont(13)
                .foregroundStyle(Tokens.Colour.deepHeather)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// The conflict of a run edit, with the fields that two devices changed to different values.
struct RunConflictSection: View {
    let fields: [RunEdit.Field]
    let edit: RunEdit
    let newer: RunEdit
    let onTakeNewer: () -> Void

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        ConflictSection(rows: fields.map { .init(name: $0.title, mine: text($0, edit), newer: text($0, newer), isText: $0.isText) })
        Section { Button("Use newer values", action: onTakeNewer) }
    }

    private func text(_ field: RunEdit.Field, _ edit: RunEdit) -> String {
        switch field {
        case .title: edit.title.isEmpty ? "None" : edit.title
        case .family: edit.family?.title ?? "None"
        case .surface: edit.surface?.title ?? "None"
        case .shoe: edit.shoeId == nil ? "None" : model.shoe(id: edit.shoeId)?.name ?? "Unknown shoe"
        case .effort: edit.effort.map { "\($0) \(CheckInSheet.effortName($0))" } ?? "Not rated"
        case .powerSource: (edit.powerSource ?? .unknown).title
        case .race: edit.race.title
        case .note: edit.note.isEmpty ? "None" : edit.note
        }
    }
}
