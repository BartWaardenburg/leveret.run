import LeveretCore
import SwiftUI

/// The quick check-in after a run: the shoe, the effort from 1 to 5, and a note. It saves with `PATCH /runs/:id`.
struct CheckInSheet: View {
    let run: RunRecord

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var shoeId: String?
    @State private var effort: Int?
    @State private var note = ""
    @State private var isSaving = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(run.displayTitle)
                            .font(Tokens.Font.display(size: 24))
                            .foregroundStyle(Tokens.Colour.ink)
                        FactLine("\(RunFormat.distance(meters: run.distanceM)) km", RunFormat.duration(seconds: Double(run.durationSec)))
                            .font(.system(size: 15).monospacedDigit())
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(title: "Shoe")
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 10) {
                                ForEach(model.activeShoes) { shoe in
                                    ShoeChoice(shoe: shoe, isSelected: shoeId == shoe.id) { shoeId = shoe.id }
                                }
                            }
                        }
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(title: "Effort", trailing: effort.map { Self.effortName($0) })
                        HStack(spacing: 10) {
                            ForEach(1...5, id: \.self) { value in
                                Button {
                                    effort = value
                                } label: {
                                    Text("\(value)")
                                        .font(.system(size: 18, weight: .semibold).monospacedDigit())
                                        .frame(maxWidth: .infinity, minHeight: 48)
                                        .foregroundStyle(effort == value ? Tokens.Colour.surface : Tokens.Colour.ink)
                                        .background(
                                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                                .fill(effort == value ? Tokens.Colour.deepOlive : Tokens.Colour.surface)
                                        )
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                                .strokeBorder(Tokens.Colour.line, lineWidth: effort == value ? 0 : 1)
                                        )
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Effort \(value), \(Self.effortName(value))")
                                .accessibilityAddTraits(effort == value ? .isSelected : [])
                            }
                        }
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        SectionTitle(title: "Note")
                        TextField("Legs, weather, anything", text: $note, axis: .vertical)
                            .lineLimit(3...6)
                            .padding(12)
                            .background(RoundedRectangle(cornerRadius: 12).fill(Tokens.Colour.surface))
                            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Tokens.Colour.line))
                    }
                }
                .padding(PhoneLayout.gutter)
            }
            .leveretScreen()
            .navigationTitle("Check in")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(isSaving || (shoeId == nil && effort == nil && note.isEmpty))
                }
            }
            .onAppear {
                shoeId = run.shoeId ?? model.activeShoes.first { $0.defaultFamilies.contains(where: { $0 == run.family }) }?.id
                effort = run.effort
                note = run.note ?? ""
            }
        }
        .presentationDetents([.large])
    }

    private func save() async {
        isSaving = true
        let patch = RunPatch(
            from: run, title: run.title, family: run.family, shoeId: shoeId, effort: effort, note: note, surface: run.surface
        )
        if await model.updateRun(id: run.id, patch: patch) { dismiss() }
        isSaving = false
    }

    static func effortName(_ value: Int) -> String {
        ["Very easy", "Easy", "Moderate", "Hard", "All out"][max(0, min(4, value - 1))]
    }
}

/// One shoe card with its silhouette and its kilometers.
private struct ShoeChoice: View {
    let shoe: ShoeRecord
    let isSelected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 6) {
                ShoeSilhouette(shoe: shoe).frame(width: 96, height: 40)
                Text(shoe.name)
                    .font(.system(size: 14, weight: .semibold))
                    .lineLimit(1)
                    .foregroundStyle(Tokens.Colour.ink)
                Text("\(Int(shoe.totalKm)) km")
                    .font(.system(size: 12).monospacedDigit())
                    .foregroundStyle(Tokens.Colour.muted)
            }
            .padding(12)
            .frame(width: 132, alignment: .leading)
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
