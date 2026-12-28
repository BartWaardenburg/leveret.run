import Foundation
import LeveretCore
import Security
import Testing

/// A Keychain in memory that can refuse a kind of call, as the system does while the watch is locked.
private final class FakeKeychain: KeychainItems, @unchecked Sendable {
    enum Call { case copy, add, update }

    var items: [String: Data] = [:]
    var refused: Set<Call> = []

    func copy(account: String) -> (status: OSStatus, data: Data?) {
        guard !refused.contains(.copy) else { return (errSecInteractionNotAllowed, nil) }
        return items[account].map { (errSecSuccess, $0) } ?? (errSecItemNotFound, nil)
    }

    func add(account: String, data: Data) -> OSStatus {
        guard items[account] == nil else { return errSecDuplicateItem }
        guard !refused.contains(.add) else { return errSecInteractionNotAllowed }
        items[account] = data
        return errSecSuccess
    }

    func update(account: String, data: Data) -> OSStatus {
        guard items[account] != nil else { return errSecItemNotFound }
        guard !refused.contains(.update) else { return errSecInteractionNotAllowed }
        items[account] = data
        return errSecSuccess
    }

    func delete(account: String) -> OSStatus {
        items.removeValue(forKey: account) == nil ? errSecItemNotFound : errSecSuccess
    }
}

/// The token of an ended session is the only way to end it on the server, so no Keychain error may lose it.
@Suite struct WatchTokenStoreTests {
    private let keychain = FakeKeychain()
    private var store: TokenStore { TokenStore(keychain: keychain) }

    private func unpair() throws -> Bool {
        store.unpair(serverURL: try #require(URL(string: "https://api.example.test")), nowMs: 1000)
    }

    private var endedTokens: [String]? { store.readEnded()?.sessions.map(\.token) }

    @Test func anUnpairingMovesEachTokenToTheLogouts() throws {
        for token in ["first", "second"] {
            #expect(store.save(token: token, owner: "me"))
            #expect(try unpair())
            #expect(store.read() == nil && store.readOwner() == nil)
        }
        #expect(endedTokens == ["first", "second"])
        #expect(store.saveEnded(EndedWatchSessions()))
        #expect(keychain.items.isEmpty)
    }

    @Test(arguments: [true, false])
    func aRefusedWriteKeepsTheLogoutsAndThePairing(hasLogout: Bool) throws {
        if hasLogout {
            store.save(token: "first", owner: "me")
            #expect(try unpair())
        }
        store.save(token: "second", owner: "me")
        keychain.refused = [.add, .update]
        #expect(try !unpair())
        #expect(store.read() == "second" && store.readOwner() == "me")
        #expect(endedTokens == (hasLogout ? ["first"] : []))

        keychain.refused = []
        #expect(try unpair())
        #expect(endedTokens == (hasLogout ? ["first", "second"] : ["second"]))
    }

    @Test func aRefusedReadDoesNotReplaceTheLogouts() throws {
        store.save(token: "first", owner: "me")
        #expect(try unpair())
        store.save(token: "second", owner: "me")
        keychain.refused = [.copy]
        #expect(store.readEnded() == nil)
        #expect(try !unpair())
        keychain.refused = []
        #expect(endedTokens == ["first"])
        #expect(store.read() == "second")
    }

    @Test func aRefusedReadReportsUnavailableAndKeepsThePairing() {
        #expect(store.save(token: "first", owner: "me"))
        keychain.refused = [.copy]
        #expect(store.readToken() == .unavailable)
        #expect(store.readOwnerSecret() == .unavailable)
        #expect(keychain.items.count == 2)
    }
}
