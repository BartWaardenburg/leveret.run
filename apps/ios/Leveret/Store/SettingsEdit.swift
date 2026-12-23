import Foundation
import LeveretCore

extension SettingsRecord {
    /// The values that the runner can change. The time zone is not one of them: the phone sends it by itself.
    enum Field: CaseIterable, Sendable {
        case distanceUnit, powerDisplay, tempUnit, powerSmoothing, autoPause, powerSourceMode, cpMode, manualCp

        /// The fields that choose the critical power behind the power targets, and its source.
        static let ofTargets: Set<Field> = [.powerSourceMode, .cpMode, .manualCp]
    }

    /// `true` when `other` holds the value of this field. A manual critical power without a source belongs to each source.
    func matches(_ other: SettingsRecord, _ field: Field) -> Bool {
        switch field {
        case .distanceUnit: distanceUnit == other.distanceUnit
        case .powerDisplay: powerDisplay == other.powerDisplay
        case .tempUnit: tempUnit == other.tempUnit
        case .powerSmoothing: powerSmoothingSec == other.powerSmoothingSec
        case .autoPause: autoPauseEasy == other.autoPauseEasy
        case .powerSourceMode: powerSourceMode == other.powerSourceMode
        case .cpMode: cpMode == other.cpMode
        case .manualCp: manualCpWatts == other.manualCpWatts && (manualCpSource == nil || manualCpSource == other.manualCpSource)
        }
    }

    /// The fields that a save of these settings sends when the server can have each of `possible`.
    ///
    /// The manual critical power counts only in the manual mode. It goes with a change to that mode.
    func changes(from possible: [SettingsRecord]) -> Set<Field> {
        var fields = Set(Field.allCases.filter { field in possible.contains { !matches($0, field) } })
        if cpMode == .auto { fields.remove(.manualCp) } else if fields.contains(.cpMode) { fields.insert(.manualCp) }
        return fields
    }

    /// The fields of `changed` that another device gave a third value: not the one of this phone, and none that the phone saw.
    ///
    /// The manual critical power counts only in the manual mode, so a new mode of another device contests that value too.
    func contested(_ changed: Set<Field>, by newer: SettingsRecord, seen: [SettingsRecord]) -> Set<Field> {
        (changed.contains(.manualCp) ? changed.union([.cpMode]) : changed).filter { field in
            !matches(newer, field) && !seen.contains { newer.matches($0, field) }
        }
    }

    /// `true` when the server makes other power targets from `other` than from these settings.
    func givesOtherTargets(than other: SettingsRecord) -> Bool { Field.ofTargets.contains { !matches(other, $0) || !other.matches(self, $0) } }

    /// Takes the value of one field from `other`.
    mutating func take(_ field: Field, from other: SettingsRecord) {
        switch field {
        case .distanceUnit: distanceUnit = other.distanceUnit
        case .powerDisplay: powerDisplay = other.powerDisplay
        case .tempUnit: tempUnit = other.tempUnit
        case .powerSmoothing: powerSmoothingSec = other.powerSmoothingSec
        case .autoPause: autoPauseEasy = other.autoPauseEasy
        case .powerSourceMode: powerSourceMode = other.powerSourceMode
        case .cpMode: cpMode = other.cpMode
        case .manualCp: (manualCpWatts, manualCpSource) = (other.manualCpWatts, other.manualCpSource)
        }
    }
}

/// The settings that a form holds: the chosen values, the typed critical power, and the settings that a save starts from.
///
/// Newer settings can arrive behind the form. The form keeps each value that the runner changed and takes the others.
struct SettingsEdit: Equatable, Sendable {
    /// The chosen values. The critical power of the form is in ``manualCp``.
    var draft: SettingsRecord
    /// The typed critical power in watts.
    var manualCp: String
    /// The settings that a save starts from.
    private(set) var base: SettingsRecord
    /// The power source that is active on the server, or `nil` when the phone does not know it.
    var activeSource: RecordingPowerSource?
    private var contested: Set<SettingsRecord.Field> = []

    init(_ settings: SettingsRecord) {
        draft = settings
        manualCp = Self.text(settings)
        base = settings
    }

    /// The settings of the form. A typed critical power has the source that is active after the save.
    var settings: SettingsRecord {
        var settings = draft
        settings.take(.manualCp, from: base)
        if isManualCpTyped { settings.manualCpWatts = ManualCpEntry.watts(manualCp) }
        let isFirstUse = draft.cpMode == .manual && base.cpMode == .auto && base.manualCpSource == nil
        if isManualCpTyped || isFirstUse { settings.manualCpSource = sourceAfterSave }
        return settings
    }

    /// The source of the critical power in the form. A save sends exactly this source.
    var manualSource: RecordingPowerSource? { settings.manualCpSource?.measured }

    /// The chosen power source, or else the active one of the server.
    private var sourceAfterSave: RunPowerSource? {
        switch draft.powerSourceMode {
        case .pod: .pod
        case .watch: .watch
        case .auto, nil: activeSource.flatMap { RunPowerSource(rawValue: $0.rawValue) }
        }
    }

    /// `true` for a value of the runner. The same watts of another device can have another source.
    private var isManualCpTyped: Bool { manualCp != Self.text(base) || contested.contains(.manualCp) }

    var isChanged: Bool { !settings.changes(from: [base]).isEmpty }

    var canSave: Bool { settings.cpMode == .auto || settings.manualCpWatts != nil }

    /// Continues from the settings that arrived. The next save starts from them.
    mutating func `continue`(from newer: SettingsRecord) {
        let mine = settings
        let changed = mine.changes(from: [base])
        let open = mine.contested(changed, by: newer, seen: [base]).union(contested.intersection(changed).filter { !mine.matches(newer, $0) })
        var next = newer
        for field in changed.union(open) { next.take(field, from: mine) }
        if !changed.contains(.manualCp) { manualCp = Self.text(newer) }
        (draft, base, contested) = (next, newer, open)
    }

    /// Drops the values of the runner.
    mutating func takeNewer() {
        let source = activeSource
        self = SettingsEdit(base)
        activeSource = source
    }

    /// The values of the runner next to the newer ones, for the fields that another device changed too.
    var conflictRows: [ConflictSection.Row] {
        let mine = settings
        let open = contested.intersection(mine.changes(from: [base]))
        return SettingsRecord.Field.allCases.filter(open.contains).map { field in
            guard field == .manualCp else { return .init(name: field.title, mine: mine.text(field), newer: base.text(field)) }
            guard mine.manualCpWatts != base.manualCpWatts else {
                return .init(name: "CP source", mine: mine.manualCpSource?.title ?? "-", newer: base.manualCpSource?.title ?? "-")
            }
            return .init(name: field.title, mine: manualCp.isEmpty ? "-" : manualCp, newer: base.text(field))
        }
    }

    private static func text(_ settings: SettingsRecord) -> String { settings.manualCpWatts.map(RunFormat.whole) ?? "" }
}

private extension SettingsRecord.Field {
    var title: String {
        switch self {
        case .distanceUnit: "Distance"
        case .powerDisplay: "Power"
        case .tempUnit: "Temperature"
        case .powerSmoothing: "Smoothing s"
        case .autoPause: "Auto-pause"
        case .powerSourceMode: "Power source"
        case .cpMode: "CP from"
        case .manualCp: "CP W"
        }
    }
}

private extension SettingsRecord {
    func text(_ field: Field) -> String {
        switch field {
        case .distanceUnit: distanceUnit.rawValue
        case .powerDisplay: powerDisplay == .watts ? "W" : "% CP"
        case .tempUnit: tempUnit == .c ? "°C" : "°F"
        case .powerSmoothing: RunFormat.whole(powerSmoothingSec)
        case .autoPause: autoPauseEasy ? "On" : "Off"
        case .powerSourceMode: powerSourceMode?.title ?? "-"
        case .cpMode: cpMode == .auto ? "Runs" : "Manual"
        case .manualCp: manualCpWatts.map(RunFormat.whole) ?? "-"
        }
    }
}
