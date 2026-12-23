import LeveretCore
import SwiftUI

/// The quick check-in after a run: the shoe, the effort from 1 to 5, and a note. It saves with `PATCH /runs/:id`.
struct CheckInSheet: View {
    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// The run that the check-in starts from.
    @State private var run: RunRecord
    @State private var edit: RunEdit
    /// The values that the form shows before the runner changes one, with the usual shoe of the family.
    @State private var untouched: RunEdit
    /// The fields that another device changed too.
    @State private var conflicts: [RunEdit.Field] = []
    @State private var isSaving = false

    init(run: RunRecord) {
        _run = State(initialValue: run)
        _edit = State(initialValue: RunEdit(run))
        _untouched = State(initialValue: RunEdit(run))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(run.displayTitle)
                            .displayFont(24)
                            .foregroundStyle(Tokens.Colour.ink)
                        FactLine(model.units.text(meters: run.distanceM), RunFormat.duration(seconds: Double(run.durationSec)))
                            .scaledFont(15)
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                    if !conflicts.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            RunConflictSection(fields: conflicts, edit: edit, newer: RunEdit(run)) {
                                for field in conflicts { edit.take(field, from: RunEdit(run)) }
                                conflicts = []
                            }
                        }
                        .leveretCard()
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(title: "Shoe")
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(alignment: .top, spacing: 10) {
                                ForEach(model.activeShoes) { shoe in
                                    ShoeChoice(shoe: shoe, unit: model.units, isSelected: edit.shoeId == shoe.id) { edit.shoeId = shoe.id }
                                }
                            }
                        }
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(title: "Effort", trailing: edit.effort.map { Self.effortName($0) })
                        HStack(spacing: 10) {
                            ForEach(1...5, id: \.self) { value in
                                Button {
                                    edit.effort = value
                                } label: {
                                    Text("\(value)")
                                        .scaledFont(18, weight: .semibold)
                                        .frame(maxWidth: .infinity, minHeight: 48)
                                        .foregroundStyle(edit.effort == value ? Tokens.Colour.surface : Tokens.Colour.ink)
                                        .background(
                                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                                .fill(edit.effort == value ? Tokens.Colour.deepOlive : Tokens.Colour.surface)
                                        )
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                                .strokeBorder(Tokens.Colour.line, lineWidth: edit.effort == value ? 0 : 1)
                                        )
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Effort \(value), \(Self.effortName(value))")
                                .accessibilityAddTraits(edit.effort == value ? .isSelected : [])
                            }
                        }
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(title: "Note")
                        TextField("Legs, weather, anything", text: $edit.note, axis: .vertical)
                            .lineLimit(3...6)
                            .padding(12)
                            .background(RoundedRectangle(cornerRadius: 12).fill(Tokens.Colour.surface))
                            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Tokens.Colour.line))
                    }
                }
                .padding(PhoneLayout.gutter)
            }
            .leveretScreen()
            .showsFormErrors()
            .revealsConflict(!conflicts.isEmpty)
            .navigationTitle("Check-in")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(isSaving || (edit.shoeId == nil && edit.effort == nil && edit.note.isEmpty))
                }
            }
            .onAppear {
                guard edit.shoeId == nil else { return }
                edit.shoeId = model.activeShoes.first { $0.defaultFamilies.contains(where: { $0 == run.family }) }?.id
                untouched = edit
            }
        }
        // A swipe must not drop the typed values.
        .interactiveDismissDisabled(isSaving || !conflicts.isEmpty || edit != untouched)
        .presentationDetents([.large])
    }

    private func save() async {
        isSaving = true
        model.errorMessage = nil
        switch await model.save(edit, of: run) {
        case .saved: dismiss()
        case let .changedElsewhere(newer): (edit, run, conflicts) = edit.resolved(from: run, newer: newer)
        case .notSaved: break
        }
        isSaving = false
    }

    static func effortName(_ value: Int) -> String {
        ["Very easy", "Easy", "Moderate", "Hard", "All out"][max(0, min(4, value - 1))]
    }
}

/// One shoe card with its silhouette and its kilometers.
private struct ShoeChoice: View {
    let shoe: ShoeRecord
    let unit: DistanceUnitChoice
    let isSelected: Bool
    let action: () -> Void

    /// The width of a card, scaled with the text so the shoe name keeps its room at each text size.
    @ScaledMetric(relativeTo: .subheadline) private var width: CGFloat = 148

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 6) {
                ShoeSilhouette(shoe: shoe).frame(width: 96, height: 40)
                Text(shoe.name)
                    .scaledFont(14, weight: .semibold)
                    .fixedSize(horizontal: false, vertical: true)
                    .foregroundStyle(Tokens.Colour.ink)
                Text(unit.text(meters: shoe.totalKm * 1000, digits: 0))
                    .scaledFont(12)
                    .foregroundStyle(Tokens.Colour.muted)
            }
            .padding(12)
            .frame(width: width, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Tokens.Colour.surface))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(isSelected ? Tokens.Colour.olive : Tokens.Colour.line, lineWidth: isSelected ? 2 : 1)
            )
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}
