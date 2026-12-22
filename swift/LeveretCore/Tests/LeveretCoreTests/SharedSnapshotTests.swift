import Foundation
import LeveretCore
import Testing

private func temporaryStore() -> SharedSnapshotStore {
    SharedSnapshotStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent("shared-snapshot-\(UUID().uuidString)"))
}

private func sampleSnapshot(generatedAtMs: Int64 = 1_766_400_000_000) -> SharedSnapshot {
    SharedSnapshot(
        generatedAtMs: generatedAtMs,
        source: .live,
        distanceUnit: .km,
        fitness: SharedSnapshot.Fitness(cpWatts: 305, wPrimeJoules: 18_400, form: -7, formDate: "2026-12-22"),
        upcoming: [
            SharedSnapshot.PlannedRun(
                id: "run-1",
                name: "5 x 4 min threshold",
                date: "2026-12-26",
                family: .reps,
                plannedMeters: 10_400,
                plannedSeconds: 3_300,
                steps: [
                    PreparedStep(name: "Warm-up", kind: .warmUp, end: .time(seconds: 900), target: .power(minWatts: 200, maxWatts: 240)),
                    PreparedStep(name: "Rep", kind: .work, end: .time(seconds: 240), target: .power(minWatts: 300, maxWatts: 320)),
                ],
                onWatch: true
            ),
        ],
        week: SharedSnapshot.Week(startDate: "2026-12-21", doneKm: 24.7, plannedKm: 57.1)
    )
}

@Test func aSavedSnapshotLoadsWithEqualValues() throws {
    let store = temporaryStore()
    defer { try? store.clear() }
    let snapshot = sampleSnapshot()
    #expect(try store.save(snapshot))
    #expect(store.load() == snapshot)
}

@Test func aMissingSnapshotLoadsAsNil() {
    #expect(temporaryStore().load() == nil)
}

@Test func aSnapshotOfAnotherVersionLoadsAsNil() throws {
    let store = temporaryStore()
    defer { try? store.clear() }
    var snapshot = sampleSnapshot()
    snapshot.version = SharedSnapshot.formatVersion + 1
    try store.save(snapshot)
    #expect(store.load() == nil)
}

@Test func anEqualSnapshotWithANewWriteTimeIsNotAChange() throws {
    let store = temporaryStore()
    defer { try? store.clear() }
    #expect(try store.save(sampleSnapshot(generatedAtMs: 1)))
    let before = try Data(contentsOf: store.fileURL)
    #expect(try store.save(sampleSnapshot(generatedAtMs: 2)) == false)
    #expect(try Data(contentsOf: store.fileURL) == before)
    #expect(store.load()?.generatedAtMs == 1)
}

@Test func aChangedValueIsWritten() throws {
    let store = temporaryStore()
    defer { try? store.clear() }
    try store.save(sampleSnapshot())
    var changed = sampleSnapshot()
    changed.upcoming[0].onWatch = false
    #expect(try store.save(changed))
    #expect(store.load()?.upcoming.first?.onWatch == false)
}

@Test func equalSnapshotsGiveEqualBytes() throws {
    let first = temporaryStore()
    let second = temporaryStore()
    defer {
        try? first.clear()
        try? second.clear()
    }
    try first.save(sampleSnapshot())
    try second.save(sampleSnapshot())
    #expect(try Data(contentsOf: first.fileURL) == Data(contentsOf: second.fileURL))
}

@Test func aDamagedFileLoadsAsNil() throws {
    let store = temporaryStore()
    defer { try? store.clear() }
    try FileManager.default.createDirectory(at: store.directory, withIntermediateDirectories: true)
    try Data("{\"version\":1,".utf8).write(to: store.fileURL)
    #expect(store.load() == nil)
}

@Test func aSaveReplacesADamagedFile() throws {
    let store = temporaryStore()
    defer { try? store.clear() }
    try FileManager.default.createDirectory(at: store.directory, withIntermediateDirectories: true)
    try Data("not json".utf8).write(to: store.fileURL)
    #expect(try store.save(sampleSnapshot()))
    #expect(store.load() == sampleSnapshot())
}

@Test func clearRemovesTheFileAndAcceptsAMissingFile() throws {
    let store = temporaryStore()
    try store.save(sampleSnapshot())
    try store.clear()
    #expect(store.load() == nil)
    try store.clear()
}

@Test func theSnapshotUsesTheSharedIdentifiers() {
    #expect(SharedSnapshot.appGroup == "group.run.leveret.shared")
    #expect(SharedSnapshot.fileName == "shared-snapshot.json")
    #expect(temporaryStore().fileURL.lastPathComponent == "shared-snapshot.json")
}
