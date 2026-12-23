import Foundation
import LeveretCore

/// The values of a run that the runner can edit, as a form holds them.
struct RunEdit: Equatable, Sendable {
    enum Field: String, CaseIterable, Sendable {
        case title, family, surface, shoe, effort, powerSource, race, note
        var title: String { self == .powerSource ? "Power source" : rawValue.capitalized }
        /// `true` for text of any length.
        var isText: Bool { self == .title || self == .note }
    }

    var title: String
    var family: RecordingFamily?
    var surface: RunSurfaceChoice?
    var shoeId: String?
    /// The effort from 1 to 5, or `nil` for a run without a rating.
    var effort: Int?
    var note: String
    /// `nil` for a run of an older server, which does not take a source.
    var powerSource: RunPowerSource?
    var race: RaceChoice

    init(_ run: RunRecord) {
        title = run.title ?? ""
        family = run.family
        surface = run.surface
        shoeId = run.shoeId
        effort = run.effort
        note = run.note ?? ""
        powerSource = run.powerSource
        race = run.raceChoice
    }

    /// The request that changes `run` into this edit. It names the version of the run, so the server refuses it after another change.
    func patch(from run: RunRecord) -> RunPatch {
        RunPatch(
            from: run, title: title, family: family, shoeId: shoeId, effort: effort, note: note, surface: surface, powerSource: powerSource,
            race: race, baseChangeSeq: run.changeSeq
        )
    }

    /// The fields that differ from `other`. Empty text and text of spaces are the same.
    func changes(from other: RunEdit) -> [Field] {
        Field.allCases.filter { value($0) != other.value($0) }
    }

    /// The fields that this edit and `newer` both changed after `opened`, to different values.
    func conflicts(opened: RunEdit, newer: RunEdit) -> [Field] {
        changes(from: opened).filter { newer.value($0) != value($0) && newer.value($0) != opened.value($0) }
    }

    /// This edit on top of a newer run: each field that the runner did not change takes the newer value.
    func onTop(of newer: RunEdit, opened: RunEdit) -> RunEdit {
        var edit = self
        let mine = changes(from: opened)
        for field in Field.allCases where !mine.contains(field) { edit.take(field, from: newer) }
        return edit
    }

    /// The state of a form after a conflict: the edit on top of the newer run, that run, and the fields to choose.
    func resolved(from opened: RunRecord, newer: RunRecord) -> (edit: RunEdit, opened: RunRecord, conflicts: [Field]) {
        let (before, after) = (RunEdit(opened), RunEdit(newer))
        return (onTop(of: after, opened: before), newer, conflicts(opened: before, newer: after))
    }

    /// This edit with the values of `lost` that `newer` has too. The phone sent `lost` itself, so they are no change of another device.
    func confirming(_ lost: LostRunEdit, in newer: RunEdit) -> RunEdit {
        var edit = self
        for field in lost.fields where newer.value(field) == lost.edit.value(field) { edit.take(field, from: lost.edit) }
        return edit
    }

    mutating func take(_ field: Field, from other: RunEdit) {
        switch field {
        case .title: title = other.title
        case .family: family = other.family
        case .surface: surface = other.surface
        case .shoe: shoeId = other.shoeId
        case .effort: effort = other.effort
        case .powerSource: powerSource = other.powerSource
        case .race: race = other.race
        case .note: note = other.note
        }
    }

    private func value(_ field: Field) -> AnyHashable? {
        switch field {
        case .title: RunPatch.text(title)
        case .family: family
        case .surface: surface
        case .shoe: shoeId
        case .effort: effort
        case .powerSource: powerSource
        case .race: race
        case .note: RunPatch.text(note)
        }
    }
}

/// An edit of a run whose answer did not arrive, with its changed fields. The server can have it.
struct LostRunEdit: Equatable, Sendable {
    let edit: RunEdit
    let fields: [RunEdit.Field]
}

/// The identifiers of new routes and shoes that the server did not confirm.
///
/// A second attempt with the same content sends the same identifier, so a lost answer never makes a second item.
struct NewItemIds {
    private var ids: [AnyHashable: String] = [:]

    mutating func id(for content: some Hashable) -> String {
        if let id = ids[content] { return id }
        let id = UUID().uuidString.lowercased()
        ids[content] = id
        return id
    }

    /// `true` when `id` belongs to an item whose answer did not arrive. The server can have that item.
    func isOpen(_ id: String) -> Bool { ids.values.contains(id) }

    /// Ends the attempts for `content`. The next item with this content is another item.
    mutating func finish(_ content: some Hashable) { ids[content] = nil }

    /// Ends the attempts whose item is deleted. The server never uses an identifier again.
    mutating func forget(_ deleted: Set<String>) { ids = ids.filter { !deleted.contains($0.value) } }
}
