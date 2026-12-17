import Foundation
import LeveretCore
import Testing

// The phone decodes these documents with `JSONDecoder` and sends the patches with `JSONEncoder`.
// Each JSON text below has the shape that `apps/api` returns or accepts.

@Test func aRecordsDocumentWithNullPowerAndHeartRateDecodes() throws {
    let json = #"""
    {"version":1,"year":2026,"distances":[{"distanceM":5000,
      "allTime":[{"distanceM":5000,"runId":"run-a","elapsedSeconds":1180,"date":"2026-11-02","avgPower":null,"avgHr":150}],
      "currentYear":[{"distanceM":5000,"runId":"run-b","elapsedSeconds":1210,"date":"2026-12-01","avgPower":301.5,"avgHr":null}]}]}
    """#
    let report = try JSONDecoder().decode(RecordsReport.self, from: Data(json.utf8))
    let set = try #require(report.distances.first)
    #expect(report.year == 2026)
    #expect(set.allTime.first?.avgPower == nil)
    #expect(set.allTime.first?.avgHr == 150)
    #expect(set.currentYear.first?.avgPower == 301.5)
    #expect(set.currentYear.first?.avgHr == nil)
}

@Test func aRecordsDocumentWithoutTheAveragesDecodes() throws {
    let json = #"{"year":2026,"distances":[{"distanceM":1000,"allTime":[{"distanceM":1000,"runId":"r","elapsedSeconds":200,"date":"2026-01-01"}],"currentYear":[]}]}"#
    let report = try JSONDecoder().decode(RecordsReport.self, from: Data(json.utf8))
    #expect(report.distances.first?.allTime.first?.avgPower == nil)
}

@Test func theStepResultsOfARunDetailDecode() throws {
    let json = #"""
    [{"stepIndex":1,"name":"Rep 1","kind":"work","startedAtSec":600,"endedAtSec":780,"actualDurationSec":180,
      "actualDistanceM":810.5,"averagePowerW":352,"averageHeartRateBpm":null,"averageSpeedMps":4.5,
      "plannedDurationSec":180,"plannedDistanceM":null,"plannedMinPowerW":340,"plannedMaxPowerW":360,"inTargetPct":82.5}]
    """#
    let steps = try JSONDecoder().decode([RunStepResult].self, from: Data(json.utf8))
    let step = try #require(steps.first)
    #expect(step.kind == .work)
    #expect(step.averageHeartRateBpm == nil)
    #expect(step.plannedPowerRange == 340...360)
    #expect(step.inTargetPct == 82.5)
}

@Test func aStepWithoutAPowerTargetHasNoRange() {
    let step = RunStepResult(stepIndex: 0, name: "Warm up", kind: .warmUp, startedAtSec: 0, endedAtSec: 600, actualDurationSec: 600, actualDistanceM: 1800)
    #expect(step.plannedPowerRange == nil)
}

private struct SamplePatch: Encodable {
    var shoeId: PatchField<String> = .unchanged
    var effort: PatchField<Int> = .unchanged
    var note: PatchField<String> = .unchanged

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(patch: shoeId, forKey: .shoeId)
        try container.encode(patch: effort, forKey: .effort)
        try container.encode(patch: note, forKey: .note)
    }

    private enum CodingKeys: String, CodingKey { case shoeId, effort, note }
}

private func json(_ patch: SamplePatch) throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    return String(decoding: try encoder.encode(patch), as: UTF8.self)
}

@Test func aClearedFieldEncodesAsJsonNull() throws {
    let patch = SamplePatch(shoeId: .clear, effort: .set(4), note: .unchanged)
    #expect(try json(patch) == #"{"effort":4,"shoeId":null}"#)
}

@Test func anUnchangedPatchEncodesAsAnEmptyObject() throws {
    #expect(try json(SamplePatch()) == "{}")
}

@Test func aChangeComparesTheOldAndTheNewValue() {
    #expect(PatchField<String>.change(from: "shoe-1", to: "shoe-1") == .unchanged)
    #expect(PatchField<String>.change(from: "shoe-1", to: nil) == .clear)
    #expect(PatchField<String>.change(from: nil, to: "shoe-2") == .set("shoe-2"))
    #expect(PatchField<Int>.change(from: nil, to: nil) == .unchanged)
}

@Test func aFieldAppliesToTheCurrentValue() {
    #expect(PatchField<Int>.unchanged.applied(to: 3) == 3)
    #expect(PatchField<Int>.clear.applied(to: 3) == nil)
    #expect(PatchField<Int>.set(5).applied(to: nil) == 5)
}

@Test func aLateEveningRunInAmsterdamKeepsItsUtcDay() {
    // 2026-12-16 23:30 UTC is 2026-12-17 00:30 in Amsterdam. The API files the run on 2026-12-16.
    let startedAt: Int64 = 1_797_463_800_000
    #expect(IsoDay.utcString(epochMs: startedAt) == "2026-12-16")
    #expect(IsoDay.utcString(epochMs: 0) == "1970-01-01")
    #expect(IsoDay.utcString(epochMs: -1) == "1969-12-31")
}

@Test func removingAMissingFileOrFolderIsNotAnError() throws {
    let cache = PhoneCache(directory: FileManager.default.temporaryDirectory.appendingPathComponent("phone-cache-\(UUID().uuidString)"))
    try cache.remove(key: "runs")
    try cache.clear()
}

@Test func aRefusedRemovalThrows() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("phone-cache-\(UUID().uuidString)")
    let cache = PhoneCache(directory: root)
    try cache.save(1, key: "runs")
    try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: root.path)
    defer {
        try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: root.path)
        try? FileManager.default.removeItem(at: root)
    }
    // A process with root rights ignores the folder permissions, so the check needs an ordinary user.
    guard !FileManager.default.isDeletableFile(atPath: root.appendingPathComponent("runs.json").path) else { return }
    #expect(throws: PhoneCacheError.self) { try cache.remove(key: "runs") }
    #expect(cache.load(Int.self, key: "runs")?.value == 1)
}

@Test func derivedStepResultsAverageThePowerOfEachStep() throws {
    let steps = [
        PreparedStep(name: "Warm up", kind: .warmUp, end: .time(seconds: 2), target: .none),
        PreparedStep(name: "Rep 1", kind: .work, end: .time(seconds: 4), target: .power(minWatts: 300, maxWatts: 320)),
    ]
    let results = RunStepResult.derive(steps: steps, elapsedSec: [0, 1, 2, 3, 4, 5], powerW: [200, 210, 310, 330, 300, nil])
    #expect(results.count == 2)
    #expect(results[0].averagePowerW == 205)
    #expect(results[0].inTargetPct == nil)
    let rep = results[1]
    #expect(rep.startedAtSec == 2 && rep.endedAtSec == 6)
    #expect(abs((rep.averagePowerW ?? 0) - 940.0 / 3) < 0.0001)
    #expect(abs((rep.inTargetPct ?? 0) - 200.0 / 3) < 0.0001)
    #expect(rep.plannedPowerRange == 300...320)
}

@Test func theInTargetShareWeighsEachWorkStepByItsDuration() {
    let results = [
        RunStepResult(stepIndex: 0, name: "Warm up", kind: .warmUp, startedAtSec: 0, endedAtSec: 600, actualDurationSec: 600, actualDistanceM: 0, inTargetPct: 0),
        RunStepResult(stepIndex: 1, name: "Rep 1", kind: .work, startedAtSec: 600, endedAtSec: 900, actualDurationSec: 300, actualDistanceM: 0, inTargetPct: 100),
        RunStepResult(stepIndex: 2, name: "Rep 2", kind: .work, startedAtSec: 900, endedAtSec: 1000, actualDurationSec: 100, actualDistanceM: 0, inTargetPct: 0),
    ]
    #expect(RunStepResult.inTargetShare(results) == 0.75)
    #expect(RunStepResult.inTargetShare([]) == nil)
}
