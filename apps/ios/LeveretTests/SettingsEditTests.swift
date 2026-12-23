import Foundation
import LeveretCore
import Testing
@testable import Leveret

/// The settings form and its save, with changes of another device.
@MainActor
@Suite struct SettingsEditTests {
    private func withSettings(_ body: @MainActor (LeveretPhoneModel, FakeServer) async throws -> Void) async throws {
        try await withPhone { phone, server in
            await phone.signIn(as: "a")
            try await body(phone.model, server)
        }
    }

    private func changeElsewhere(_ server: FakeServer, _ body: (inout SettingsRecord) -> Void) throws {
        var settings = try #require(server.accounts["a"]?.settings)
        body(&settings)
        settings.changeSeq += 1
        server.accounts["a"]?.settings = settings
    }

    @Test func aSaveDoesNotReplaceTheSameValueOfAnotherDevice() async throws {
        try await withSettings { model, server in
            var changed = model.settings
            changed.powerSmoothingSec = 10
            try changeElsewhere(server) { $0.powerSmoothingSec = 30 }
            #expect(await model.saveSettings(changed) == false)
            #expect(server.accounts["a"]?.settings.powerSmoothingSec == 30)
            // The runner now sees the newer value, so a second save starts from it.
            #expect(model.settings.powerSmoothingSec == 30)
            var second = model.settings
            second.powerSmoothingSec = 10
            #expect(await model.saveSettings(second))
            #expect(server.accounts["a"]?.settings.powerSmoothingSec == 10)
        }
    }

    @Test func anotherValueOfAnotherDeviceStaysAndTheSaveGoesAgain() async throws {
        try await withSettings { model, server in
            var changed = model.settings
            changed.powerSmoothingSec = 10
            try changeElsewhere(server) { $0.tempUnit = .f }
            #expect(await model.saveSettings(changed, from: model.settings) == .saved)
            let stored = try #require(server.accounts["a"]?.settings)
            #expect(stored.powerSmoothingSec == 10 && stored.tempUnit == .f && model.settings == stored)
        }
    }

    @Test func aChangeOfOnlyTheTimeZoneNeverConflicts() async throws {
        try await withSettings { model, server in
            let zone = TimeZone.current.identifier
            let away = zone == "Asia/Tokyo" ? "Europe/Amsterdam" : "Asia/Tokyo"
            server.accounts["a"]?.settings.timeZone = away
            var edit = SettingsEdit(model.settings)
            edit.draft.tempUnit = .f
            var newer = model.settings
            newer.timeZone = away
            edit.continue(from: newer)
            #expect(edit.conflictRows.isEmpty && edit.settings.tempUnit == .f && edit.settings.timeZone == away)
            #expect(await model.saveSettings(edit.settings, from: edit.base) == .saved)
            #expect(server.count("PATCH /settings") >= 1 && server.accounts["a"]?.settings.tempUnit == .f)
            // The zone of the phone goes without a number.
            await model.refresh()
            let last = try #require(server.requests.last { $0.key == "PATCH /settings" }?.body)
            let keys = try #require(try JSONSerialization.jsonObject(with: last) as? [String: Any]).keys
            #expect(Array(keys) == ["timeZone"] && server.accounts["a"]?.settings.timeZone == zone)
        }
    }

    // MARK: The form

    private var stored: SettingsRecord {
        var settings = SettingsRecord.defaults
        (settings.cpMode, settings.manualCpWatts, settings.manualCpSource) = (.manual, 280, .pod)
        return settings
    }

    @Test func aRefreshKeepsTheTypedValuesAndTakesTheOthers() {
        var edit = SettingsEdit(stored)
        edit.manualCp = "29"
        edit.draft.distanceUnit = .mi
        var newer = stored
        (newer.tempUnit, newer.changeSeq) = (.f, 4)
        edit.continue(from: newer)
        #expect(edit.manualCp == "29" && edit.draft.distanceUnit == .mi && edit.draft.tempUnit == .f)
        #expect(edit.isChanged && !edit.canSave && edit.conflictRows.isEmpty && edit.base == newer)
    }

    @Test func aFieldThatBothChangedShowsBothValues() {
        var edit = SettingsEdit(stored)
        edit.manualCp = "290"
        var newer = stored
        (newer.manualCpWatts, newer.tempUnit) = (300, .f)
        edit.continue(from: newer)
        #expect(edit.conflictRows.map { [$0.name, $0.mine, $0.newer] } == [["CP W", "290", "300"]])
        // A refresh without news keeps the row.
        edit.continue(from: newer)
        #expect(edit.conflictRows.count == 1 && edit.settings.manualCpWatts == 290 && edit.settings.manualCpSource == nil)
        var other = edit
        other.takeNewer()
        #expect(other.manualCp == "300" && !other.isChanged && other.conflictRows.isEmpty)
        // After the save, the server holds the typed value.
        var saved = newer
        (saved.manualCpWatts, saved.manualCpSource) = (290, .watch)
        edit.continue(from: saved)
        #expect(!edit.isChanged && edit.conflictRows.isEmpty && edit.settings == saved)
    }

    /// The manual critical power counts only in the manual mode, so a change of the mode conflicts with a typed value.
    @Test func aTypedValueStaysWhenAnotherDeviceSetsTheAutomaticMode() {
        var edit = SettingsEdit(stored)
        edit.manualCp = "290"
        var newer = stored
        newer.cpMode = .auto
        // The second arrival is a refresh without news.
        for _ in 0..<2 {
            edit.continue(from: newer)
            #expect(edit.draft.cpMode == .manual && edit.manualCp == "290" && edit.settings.manualCpWatts == 290 && edit.isChanged)
            #expect(edit.conflictRows.map { [$0.name, $0.mine, $0.newer] } == [["CP from", "Manual", "Runs"]])
        }
        edit.takeNewer()
        #expect(edit.draft.cpMode == .auto && !edit.isChanged && edit.conflictRows.isEmpty)
    }

    @Test func aSaveOfATypedValueShowsTheAutomaticModeOfAnotherDevice() async throws {
        try await withSettings { model, server in
            server.accounts["a"]?.settings = stored
            await model.refresh()
            var edit = SettingsEdit(model.settings)
            edit.manualCp = "290"
            try changeElsewhere(server) { $0.cpMode = .auto }
            #expect(await model.saveSettings(edit.settings, from: edit.base) == .changedElsewhere)
            edit.continue(from: model.settings)
            #expect(edit.conflictRows.map(\.name) == ["CP from"] && edit.manualCp == "290")
            // The runner now sees the mode of the other device, so the second save counts.
            #expect(await model.saveSettings(edit.settings, from: edit.base) == .saved)
            let saved = try #require(server.accounts["a"]?.settings)
            #expect(saved.cpMode == .manual && saved.manualCpWatts == 290)
        }
    }

    // MARK: The source of a typed value

    /// The source that the form shows is the one that goes to the server, also with a new power source in the same save.
    @Test(arguments: [
        (nil, .pod), (.auto, .pod), (.pod, .pod), (.watch, .watch),
    ] as [(SettingsRecord.PowerSourceMode?, RecordingPowerSource)])
    func aTypedValueGoesWithTheSourceThatTheFormShows(mode: SettingsRecord.PowerSourceMode?, source: RecordingPowerSource) async throws {
        try await withSettings { model, server in
            server.accounts["a"]?.powerSource = .pod
            await model.refresh()
            var edit = SettingsEdit(model.settings)
            edit.activeSource = model.activePowerSource
            if let mode { edit.draft.powerSourceMode = mode }
            edit.draft.cpMode = .manual
            edit.manualCp = "290"
            #expect(edit.manualSource == source)
            #expect(await model.saveSettings(edit.settings, from: edit.base) == .saved)
            let body = try #require(server.requests.last { $0.key == "PATCH /settings" }?.body)
            let sent = try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
            #expect(sent["manualCpSource"] as? String == source.rawValue)
            #expect(server.accounts["a"]?.settings.manualCpSource?.measured == source && model.settings.manualCpSource?.measured == source)
            edit.continue(from: model.settings)
            #expect(edit.manualSource == source && !edit.isChanged)
        }
    }

    /// Only a typed value takes a new source. The stored value keeps its own.
    @Test func aNewPowerSourceKeepsTheSourceOfTheStoredValue() {
        var edit = SettingsEdit(stored)
        edit.activeSource = .pod
        edit.draft.powerSourceMode = .watch
        #expect(edit.manualSource == .pod)
        edit.manualCp = "290"
        #expect(edit.manualSource == .watch)
        edit.manualCp = "280"
        #expect(edit.manualSource == .pod && edit.settings.manualCpSource == .pod)
    }

    @Test func theSameWattsOfTwoSourcesShowTheSources() {
        var edit = SettingsEdit(stored)
        edit.activeSource = .watch
        edit.manualCp = "290"
        var newer = stored
        newer.manualCpWatts = 290
        for _ in 0..<2 {
            edit.continue(from: newer)
            #expect(edit.conflictRows.map { [$0.name, $0.mine, $0.newer] } == [["CP source", "Watch", "Pod"]])
            #expect(edit.settings.manualCpSource == .watch && edit.isChanged)
        }
        edit.takeNewer()
        #expect(edit.manualSource == .pod && !edit.isChanged)
    }

    @Test func aValueWithAFractionIsNotAChange() {
        var settings = stored
        settings.manualCpWatts = 284.6
        #expect(!SettingsEdit(settings).isChanged && SettingsEdit(settings).settings == settings)
    }
}
