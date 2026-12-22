import Foundation
import LeveretCore
import Testing

private func temporaryCaches() -> AccountCaches {
    AccountCaches(root: FileManager.default.temporaryDirectory.appendingPathComponent("account-caches-\(UUID().uuidString)"))
}

private func session(_ token: String, user: String? = nil) -> StoredSession {
    StoredSession(token: token, userId: user, method: .manual)
}

@Test func theScopeComesFromTheAccountAndHidesIt() {
    let first = session("token-1", user: "user-a").ownerScope
    #expect(first == session("token-2", user: "user-a").ownerScope)
    #expect(first != session("token-1", user: "user-b").ownerScope)
    #expect(first != session("token-1").ownerScope)
    #expect(session("token-1").ownerScope != session("token-2").ownerScope)
    #expect(session("token-1", user: "user-a").sessionScope == session("token-1").ownerScope)
    // The name is on disk, so a new build must give the same one.
    #expect(session("abc").sessionScope == "session-ba7816bf8f01cfea414140de5dae2223")
    #expect(!first.contains("user-a") && !session("token-1").ownerScope.contains("token-1"))
    #expect(PhoneCache.isValid(key: first) && PhoneCache.isValid(key: session("token-1").ownerScope))
}

@Test func anAccountNeverReadsAFileThatStayedBehind() throws {
    let caches = temporaryCaches()
    defer { try? caches.clear() }
    // No clear between the accounts: the file system refused it.
    try caches.cache(scope: session("a", user: "a").ownerScope).save(["run of A"], key: "runs")
    #expect(caches.cache(scope: session("b", user: "b").ownerScope).load([String].self, key: "runs") == nil)
}

@Test func theCleanUpKeepsOnlyTheCacheOfTheAccount() throws {
    let caches = temporaryCaches()
    defer { try? caches.clear() }
    try caches.cache(scope: "account-a").save(1, key: "runs")
    try caches.cache(scope: "account-b").save(2, key: "runs")
    // A file directly in the root has no owner.
    try PhoneCache(directory: caches.root).save(3, key: "runs")
    try caches.removeOthers(keeping: "account-b")
    #expect(try FileManager.default.contentsOfDirectory(atPath: caches.root.path) == ["account-b"])
    #expect(caches.cache(scope: "account-b").load(Int.self, key: "runs")?.value == 2)
    try temporaryCaches().removeOthers(keeping: "account-b")
}

@Test func theCacheOfASessionMovesToItsAccount() throws {
    let caches = temporaryCaches()
    defer { try? caches.clear() }
    try caches.move(from: "session-1", to: "account-a")
    try caches.cache(scope: "session-1").save("new", key: "runs", version: 7)
    try caches.cache(scope: "account-a").save("old", key: "fitness")
    try caches.move(from: "session-1", to: "account-a")
    let account = caches.cache(scope: "account-a")
    #expect(account.load(String.self, key: "runs")?.value == "new" && account.load(String.self, key: "runs")?.version == 7)
    #expect(account.load(String.self, key: "fitness") == nil)
    #expect(caches.cache(scope: "session-1").load(String.self, key: "runs") == nil)
    try caches.move(from: "account-a", to: "account-a")
    #expect(account.load(String.self, key: "runs") != nil)
}

@Test func aNewSessionKeepsThePendingFilesOfItsAccount() throws {
    let caches = temporaryCaches()
    defer { try? caches.clear() }
    func fill() throws {
        for scope in ["account-a", "account-b"] {
            try caches.cache(scope: scope).save(scope, key: "plan-edits")
            try caches.cache(scope: scope).save(scope, key: "runs")
        }
    }
    func edits(_ scope: String) -> String? { caches.cache(scope: scope).load(String.self, key: "plan-edits")?.value }
    try fill()
    try caches.clear(keeping: ["plan-edits"], of: "account-a")
    #expect(edits("account-a") == "account-a" && edits("account-b") == nil)
    #expect(caches.cache(scope: "account-a").load(String.self, key: "runs") == nil)
    try fill()
    try caches.clear(keeping: ["plan-edits"], of: nil)
    #expect(edits("account-a") == "account-a" && edits("account-b") == "account-b")
    // The server names account A for a session that started without an account.
    try caches.cache(scope: "session-1").save("new", key: "runs")
    try caches.removeOthers(keeping: "session-1", pending: ["plan-edits"])
    try caches.move(from: "session-1", to: "account-a", pending: ["plan-edits"])
    try caches.removeOthers(keeping: "account-a")
    #expect(edits("account-a") == "account-a" && edits("account-b") == nil)
    #expect(caches.cache(scope: "account-a").load(String.self, key: "runs")?.value == "new")
}
