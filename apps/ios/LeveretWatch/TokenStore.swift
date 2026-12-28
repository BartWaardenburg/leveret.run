import Foundation
import LeveretCore
import Security

/// The generic password items of one Keychain service. The tests use a fake one that refuses a write.
protocol KeychainItems: Sendable {
    func copy(account: String) -> (status: OSStatus, data: Data?)
    func add(account: String, data: Data) -> OSStatus
    func update(account: String, data: Data) -> OSStatus
    func delete(account: String) -> OSStatus
}

/// The Keychain of the watch.
///
/// The items stay on this device only, and are readable after the first unlock, so a run
/// that starts with the display off can still upload.
struct WatchKeychain: KeychainItems {
    private func query(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "run.leveret.watch",
            kSecAttrAccount as String: account,
        ]
    }

    func copy(account: String) -> (status: OSStatus, data: Data?) {
        var query = query(account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        return (status, result as? Data)
    }

    func add(account: String, data: Data) -> OSStatus {
        var attributes = query(account)
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        attributes[kSecValueData as String] = data
        return SecItemAdd(attributes as CFDictionary, nil)
    }

    func update(account: String, data: Data) -> OSStatus {
        SecItemUpdate(query(account) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    }

    func delete(account: String) -> OSStatus {
        SecItemDelete(query(account) as CFDictionary)
    }
}

/// The watch-scoped bearer token and the account that owns it, and the sessions that wait for their logout.
struct TokenStore: Sendable {
    /// The Keychain items of the watch.
    private enum Item: String {
        /// The bearer token.
        case session
        /// The identifier of the account that claimed the pairing code.
        case owner
        /// The sessions that the runner ended and the server did not end yet. ``delete()`` keeps them.
        case ended
    }

    private let keychain: any KeychainItems

    init(keychain: any KeychainItems = WatchKeychain()) {
        self.keychain = keychain
    }

    /// Returns the stored token, or `nil` before pairing.
    func read() -> String? { text(.session) }

    /// Returns the account of the stored token, or `nil` before pairing.
    func readOwner() -> String? { text(.owner) }

    /// Returns the stored token, or whether the Keychain had no item or did not answer.
    func readToken() -> StoredSecret { readSecret(.session) }

    /// Returns the account of the stored token, or whether the Keychain had no item or did not answer.
    func readOwnerSecret() -> StoredSecret { readSecret(.owner) }

    /// Replaces the stored pairing. Returns `false` and stores nothing when the Keychain refused an item.
    @discardableResult
    func save(token: String, owner: String) -> Bool {
        delete()
        guard write(.session, Data(token.utf8)), write(.owner, Data(owner.utf8)) else {
            delete()
            return false
        }
        return true
    }

    /// Returns the sessions that wait for their logout, or `nil` when the Keychain does not give them now.
    ///
    /// Without that difference, the next write would replace sessions that are still in the Keychain.
    func readEnded() -> EndedWatchSessions? {
        let (status, data) = keychain.copy(account: Item.ended.rawValue)
        guard status == errSecSuccess || status == errSecItemNotFound else { return nil }
        // An item that no build can read holds no session to end, and it must not stop each later unpairing.
        return data.flatMap { try? JSONDecoder().decode(EndedWatchSessions.self, from: $0) } ?? EndedWatchSessions()
    }

    /// Replaces the sessions that wait for their logout. An empty list removes the item.
    ///
    /// Returns `false` when the Keychain refused the change. The sessions from before the call then stay.
    @discardableResult
    func saveEnded(_ sessions: EndedWatchSessions) -> Bool {
        guard !sessions.isEmpty else { return remove(.ended) }
        guard let data = try? JSONEncoder().encode(sessions) else { return false }
        return write(.ended, data)
    }

    /// Moves the token of the pairing to the sessions that wait for their logout, and removes the pairing.
    ///
    /// Returns `false` and keeps the pairing when the Keychain refused the move. Without the token, nothing could end
    /// that session on the server.
    func unpair(serverURL: URL, nowMs: Int64) -> Bool {
        let (status, data) = keychain.copy(account: Item.session.rawValue)
        switch status {
        case errSecSuccess:
            guard let token = data.flatMap({ String(data: $0, encoding: .utf8) }), var ended = readEnded() else { return false }
            ended.add(.init(token: token, serverURL: serverURL, endedAtMs: nowMs))
            guard saveEnded(ended) else { return false }
        case errSecItemNotFound: break
        default: return false
        }
        delete()
        return true
    }

    /// Removes the token of an ended session. The account stays, because its recordings can still wait on the watch.
    func deleteToken() {
        remove(.session)
    }

    /// Removes the stored pairing.
    func delete() {
        remove(.session)
        remove(.owner)
    }

    private func text(_ item: Item) -> String? {
        let (status, data) = keychain.copy(account: item.rawValue)
        guard status == errSecSuccess, let data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private func readSecret(_ item: Item) -> StoredSecret {
        let (status, data) = keychain.copy(account: item.rawValue)
        switch status {
        case errSecSuccess:
            guard let data, let value = String(data: data, encoding: .utf8) else { return .unavailable }
            return .value(value)
        case errSecItemNotFound:
            return .absent
        default:
            return .unavailable
        }
    }

    /// Replaces the value of an item in one step, or adds the item. A refusal leaves the old value in place.
    private func write(_ item: Item, _ data: Data) -> Bool {
        let status = keychain.update(account: item.rawValue, data: data)
        guard status == errSecItemNotFound else { return status == errSecSuccess }
        return keychain.add(account: item.rawValue, data: data) == errSecSuccess
    }

    @discardableResult
    private func remove(_ item: Item) -> Bool {
        let status = keychain.delete(account: item.rawValue)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}
