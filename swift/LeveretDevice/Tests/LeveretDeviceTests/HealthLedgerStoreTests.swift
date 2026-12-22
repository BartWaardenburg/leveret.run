import Foundation
import LeveretCore
import LeveretDevice
import Testing

private let base: Int64 = 1_800_000_000_000

/// Holds each workout query until the test releases it with an answer.
private final class GatedHealthSource: HealthWorkoutSource, @unchecked Sendable {
    private let lock = NSLock()
    private var queries = 0
    private var waiting: [CheckedContinuation<[HealthSourceRun], Never>] = []

    var queryCount: Int { lock.withLock { queries } }
    var isAvailable: Bool { true }

    func shouldRequestAccess(writeWorkouts: Bool) async -> Bool { false }
    func requestAccess(writeWorkouts: Bool) async throws(HealthAccessError) {}
    func canWriteWorkouts() -> Bool { true }

    func runningWorkouts(since: Date) async throws(HealthAccessError) -> [HealthSourceRun] {
        await withCheckedContinuation { continuation in
            lock.withLock {
                queries += 1
                waiting.append(continuation)
            }
        }
    }

    func release(_ runs: [HealthSourceRun]) {
        let continuation = lock.withLock { waiting.isEmpty ? nil : waiting.removeFirst() }
        continuation?.resume(returning: runs)
    }
}

private func workout(_ uuid: String) -> HealthSourceRun {
    HealthSourceRun(uuid: uuid, sourceBundleId: "com.stryd", sourceName: "Stryd", startedAtMs: base, durationSec: 2400)
}

private func temporaryFolder() throws -> URL {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("health-ledger-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    return folder
}

@MainActor
private func waitUntil(_ condition: () -> Bool) async {
    for _ in 0..<10_000 where !condition() {
        await Task.yield()
    }
}

@MainActor
@Test func aQueryThatEndsAfterASignOutLeavesTheLedgerEmpty() async throws {
    let folder = try temporaryFolder()
    defer { try? FileManager.default.removeItem(at: folder) }
    let source = GatedHealthSource()
    let store = HealthLedgerStore(source: source, folder: folder)
    store.setSession(isLive: true, ownerId: "u1")

    let query = Task { await store.query(force: true, since: Date(timeIntervalSince1970: 0), nowMs: base, known: { [] }) }
    await waitUntil { source.queryCount == 1 }
    store.setSession(isLive: false, ownerId: nil)
    source.release([workout("A")])

    #expect(await query.value == .discarded)
    #expect(store.stored == nil)
    #expect(!FileManager.default.fileExists(atPath: folder.appendingPathComponent(HealthLedgerStore.fileName).path))
}

@MainActor
@Test func aQueryThatEndsAfterAnAccountChangeKeepsTheLedgerOfTheNewAccount() async throws {
    let folder = try temporaryFolder()
    defer { try? FileManager.default.removeItem(at: folder) }
    let source = GatedHealthSource()
    let store = HealthLedgerStore(source: source, folder: folder)
    store.setSession(isLive: true, ownerId: "u1")

    let query = Task { await store.query(force: true, since: Date(timeIntervalSince1970: 0), nowMs: base, known: { [] }) }
    await waitUntil { source.queryCount == 1 }
    store.setSession(isLive: true, ownerId: "u2")
    source.release([workout("A")])

    #expect(await query.value == .discarded)
    #expect(store.stored == nil)
    #expect(!FileManager.default.fileExists(atPath: folder.appendingPathComponent(HealthLedgerStore.fileName).path))
}

@MainActor
@Test func aQueryOfTheSameSessionStoresTheLedgerForTheNextLaunch() async throws {
    let folder = try temporaryFolder()
    defer { try? FileManager.default.removeItem(at: folder) }
    let source = FakeHealthWorkoutSource(workouts: [workout("A")])
    try await source.requestAccess(writeWorkouts: true)
    let live = HealthLedgerStore(source: source, folder: folder)
    live.setSession(isLive: true, ownerId: "u1")

    let outcome = await live.query(force: true, since: Date(timeIntervalSince1970: 0), nowMs: base, known: { [] })
    guard case let .updated(ledger) = outcome else {
        Issue.record("No ledger: \(outcome)")
        return
    }
    #expect(ledger.runs.map(\.run.uuid) == ["A"])
    #expect(HealthLedgerStore(source: source, folder: folder).stored == HealthLedgerStore.Stored(ownerId: "u1", ledger: ledger))

    live.setSession(isLive: false, ownerId: nil)
    #expect(HealthLedgerStore(source: source, folder: folder).stored == nil)
}
