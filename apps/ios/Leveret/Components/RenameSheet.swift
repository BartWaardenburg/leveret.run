import LeveretCore
import SwiftUI

/// Gives a route or a stretch another name.
///
/// The sheet stays open with the typed name until the server stored it.
struct RenameSheet: View {
    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// The item that the new name starts from.
    @State private var opened: NamedItem
    @State private var name: String
    /// `true` after another device changed the name.
    @State private var hasConflict = false
    @State private var isSaving = false
    @FocusState private var isTyping: Bool

    init(_ item: NamedItem) {
        _opened = State(initialValue: item)
        _name = State(initialValue: item.name)
    }

    var body: some View {
        NavigationStack {
            Form {
                if hasConflict { ConflictSection(rows: [.init(name: "Name", mine: name, newer: opened.name, isText: true)]) }
                LabeledContent("Name") {
                    TextField("Name", text: $name, axis: .vertical)
                        .focused($isTyping)
                        .submitLabel(.done)
                        .onChange(of: name) { _, typed in
                            // The Return key of a field with more than one line gives a new line.
                            guard typed.contains("\n") else { return }
                            name = typed.replacing("\n", with: "")
                            Task { await save() }
                        }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Tokens.Colour.canvas.ignoresSafeArea())
            .showsFormErrors()
            .revealsConflict(hasConflict)
            .navigationTitle("Rename")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save name") { Task { await save() } }.disabled(isSaving)
                }
            }
        }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(isSaving || hasConflict || name != opened.name)
        .onAppear { isTyping = true }
    }

    private func save() async {
        guard !isSaving else { return }
        let wanted = name.trimmingCharacters(in: .whitespacesAndNewlines)
        model.errorMessage = wanted.isEmpty ? "Enter a name." : nil
        guard !wanted.isEmpty else { return }
        guard wanted != opened.name else { return dismiss() }
        isSaving = true
        defer { isSaving = false }
        switch await model.rename(opened, to: wanted) {
        case .saved: dismiss()
        case let .changedElsewhere(newer): (opened, hasConflict) = (newer, true)
        case .notSaved: break
        }
    }
}
