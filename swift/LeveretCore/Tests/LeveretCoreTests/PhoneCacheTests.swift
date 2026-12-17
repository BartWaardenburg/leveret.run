import Foundation
import LeveretCore
import Testing

private struct Sample: Codable, Equatable {
    let name: String
    let km: Double
}

private func temporaryCache() -> PhoneCache {
    PhoneCache(directory: FileManager.default.temporaryDirectory.appendingPathComponent("phone-cache-\(UUID().uuidString)"))
}

@Test func aSavedValueLoadsWithItsSaveTime() throws {
    let cache = temporaryCache()
    defer { try? cache.clear() }
    let moment = Date(timeIntervalSince1970: 1_765_000_000.25)
    try cache.save([Sample(name: "Morning reps", km: 12.4)], key: "runs", now: moment)
    let entry = try #require(cache.load([Sample].self, key: "runs"))
    #expect(entry.value == [Sample(name: "Morning reps", km: 12.4)])
    #expect(abs(entry.savedAt.timeIntervalSince1970 - moment.timeIntervalSince1970) < 0.001)
}

@Test func aMissingKeyLoadsAsNil() {
    let cache = temporaryCache()
    #expect(cache.load([Sample].self, key: "fitness") == nil)
}

@Test func aSecondSaveReplacesTheFirst() throws {
    let cache = temporaryCache()
    defer { try? cache.clear() }
    try cache.save(Sample(name: "a", km: 1), key: "shoes")
    try cache.save(Sample(name: "b", km: 2), key: "shoes")
    #expect(cache.load(Sample.self, key: "shoes")?.value == Sample(name: "b", km: 2))
}

@Test func aCorruptFileLoadsAsNil() throws {
    let cache = temporaryCache()
    defer { try? cache.clear() }
    try FileManager.default.createDirectory(at: cache.directory, withIntermediateDirectories: true)
    try Data("{not json".utf8).write(to: cache.directory.appendingPathComponent("runs.json"))
    #expect(cache.load([Sample].self, key: "runs") == nil)
}

@Test func aFileWithAnotherVersionLoadsAsNil() throws {
    let cache = temporaryCache()
    defer { try? cache.clear() }
    try FileManager.default.createDirectory(at: cache.directory, withIntermediateDirectories: true)
    let json = #"{"savedAtMs":0,"value":{"km":1,"name":"a"},"version":99}"#
    try Data(json.utf8).write(to: cache.directory.appendingPathComponent("runs.json"))
    #expect(cache.load(Sample.self, key: "runs") == nil)
}

@Test func aValueOfAnotherTypeLoadsAsNil() throws {
    let cache = temporaryCache()
    defer { try? cache.clear() }
    try cache.save(Sample(name: "a", km: 1), key: "runs")
    #expect(cache.load([Int].self, key: "runs") == nil)
}

@Test func anUnsafeKeyIsRefused() {
    let cache = temporaryCache()
    #expect(throws: PhoneCacheError.invalidKey("../runs")) {
        try cache.save(Sample(name: "a", km: 1), key: "../runs")
    }
    #expect(PhoneCache.isValid(key: "run-detail-abc123"))
    #expect(!PhoneCache.isValid(key: ""))
    #expect(!PhoneCache.isValid(key: "Runs"))
    #expect(!PhoneCache.isValid(key: String(repeating: "a", count: 65)))
}

@Test func removeAndClearDeleteTheFiles() throws {
    let cache = temporaryCache()
    try cache.save(Sample(name: "a", km: 1), key: "runs")
    try cache.save(Sample(name: "b", km: 2), key: "shoes")
    try cache.remove(key: "runs")
    #expect(cache.load(Sample.self, key: "runs") == nil)
    #expect(cache.load(Sample.self, key: "shoes") != nil)
    try cache.clear()
    #expect(cache.load(Sample.self, key: "shoes") == nil)
}

@Test func theStoredByteCountIsTheSizeOfTheFileOnDisk() throws {
    let cache = temporaryCache()
    defer { try? cache.clear() }
    #expect(cache.storedByteCount(key: "routes") == nil)
    try cache.save([Sample(name: "Park loop", km: 8.2)], key: "routes")
    let file = cache.directory.appendingPathComponent("routes.json")
    let size = try Data(contentsOf: file).count
    #expect(size > 0)
    #expect(cache.storedByteCount(key: "routes") == size)
    #expect(cache.storedByteCount(key: "../routes") == nil)
}
