import Foundation
import LeveretDevice
import Testing

private struct ExclusionRefused: Error {}

private func temporaryRoot() -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("backup-folder-\(UUID().uuidString)")
}

private func names(in folder: URL) -> [String] {
    ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []).sorted()
}

@Test func aConfirmedExclusionKeepsThePrimaryFolder() throws {
    let root = temporaryRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    let primary = root.appendingPathComponent("support/relay-queues")
    let fallback = root.appendingPathComponent("caches/relay-queues")

    #expect(BackupExcludedFolder.resolve(primary: primary, fallback: fallback) == primary)
    let values = try primary.resourceValues(forKeys: [.isExcludedFromBackupKey])
    #expect(values.isExcludedFromBackup == true)
}

@Test func aFailedExclusionMovesTheRecordingsToTheFallbackFolder() throws {
    let root = temporaryRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    let primary = root.appendingPathComponent("support/relay-queues")
    let fallback = root.appendingPathComponent("caches/relay-queues")
    let owner = primary.appendingPathComponent("owner-1")
    try FileManager.default.createDirectory(at: owner, withIntermediateDirectories: true)
    try Data([1, 2, 3]).write(to: owner.appendingPathComponent("run-1.lvrr"))

    let resolved = BackupExcludedFolder.resolve(primary: primary, fallback: fallback) { url in
        guard url != primary else { throw ExclusionRefused() }
        return true
    }

    #expect(resolved == fallback)
    #expect(names(in: fallback.appendingPathComponent("owner-1")) == ["run-1.lvrr"])
    #expect(names(in: primary).isEmpty)
}

@Test func anExclusionThatDoesNotReadBackUsesTheFallbackFolder() {
    let root = temporaryRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    let primary = root.appendingPathComponent("support/health")
    let fallback = root.appendingPathComponent("caches/health")

    let resolved = BackupExcludedFolder.resolve(primary: primary, fallback: fallback) { url in url != primary }
    #expect(resolved == fallback)
}

@Test func aLaterConfirmedExclusionMovesTheFilesBackAndKeepsAFileThatIsInBoth() throws {
    let root = temporaryRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    let primary = root.appendingPathComponent("support/relay-queues")
    let fallback = root.appendingPathComponent("caches/relay-queues")
    try FileManager.default.createDirectory(at: fallback.appendingPathComponent("owner-1"), withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: primary.appendingPathComponent("owner-1"), withIntermediateDirectories: true)
    try Data([1]).write(to: fallback.appendingPathComponent("owner-1/run-1.lvrr"))
    try Data([2]).write(to: fallback.appendingPathComponent("owner-1/run-2.lvrr"))
    try Data([9]).write(to: primary.appendingPathComponent("owner-1/run-2.lvrr"))

    #expect(BackupExcludedFolder.resolve(primary: primary, fallback: fallback) { _ in true } == primary)
    #expect(names(in: primary.appendingPathComponent("owner-1")) == ["run-1.lvrr", "run-2.lvrr"])
    #expect(try Data(contentsOf: primary.appendingPathComponent("owner-1/run-2.lvrr")) == Data([9]))
    #expect(names(in: fallback.appendingPathComponent("owner-1")) == ["run-2.lvrr"])
}

@Test func noUsableFolderGivesNil() throws {
    let root = temporaryRoot()
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let blocker = root.appendingPathComponent("caches")
    try Data([0]).write(to: blocker)

    let resolved = BackupExcludedFolder.resolve(
        primary: root.appendingPathComponent("support/health"), fallback: blocker.appendingPathComponent("health")
    ) { _ in false }
    #expect(resolved == nil)
}
