import Foundation
import LeveretAPI
import LeveretCore
import LeveretDevice
import Security

/// The watch-scoped bearer token and the account that owns it, in the Keychain of the watch.
///
/// The items stay on this device only, and are readable after the first unlock, so a run
/// that starts with the display off can still upload.
enum TokenStore {
    private static let service = "run.leveret.watch"

    /// The Keychain items of one pairing.
    private enum Item: String {
        /// The bearer token.
        case session
        /// The identifier of the account that claimed the pairing code.
        case owner
        /// The sessions that the runner ended and the server did not end yet. ``delete()`` keeps them.
        case ended
    }

    /// Returns the stored token, or `nil` before pairing.
    static func read() -> String? { read(.session) }

    /// Returns the account of the stored token, or `nil` before pairing.
    static func readOwner() -> String? { read(.owner) }

    /// Replaces the stored pairing. Returns `false` and stores nothing when the Keychain refused an item.
    @discardableResult
    static func save(token: String, owner: String) -> Bool {
        delete()
        guard add(.session, value: token), add(.owner, value: owner) else {
            delete()
            return false
        }
        return true
    }

    /// Returns the sessions that wait for their logout.
    static func readEnded() -> EndedWatchSessions {
        read(.ended).flatMap { try? JSONDecoder().decode(EndedWatchSessions.self, from: Data($0.utf8)) } ?? EndedWatchSessions()
    }

    /// Replaces the sessions that wait for their logout. An empty list removes the item.
    static func saveEnded(_ sessions: EndedWatchSessions) {
        remove(.ended)
        guard !sessions.isEmpty, let data = try? JSONEncoder().encode(sessions) else { return }
        _ = add(.ended, value: String(decoding: data, as: UTF8.self))
    }

    /// Removes the token of an ended session. The account stays, because its recordings can still wait on the watch.
    static func deleteToken() {
        remove(.session)
    }

    /// Removes the stored pairing.
    static func delete() {
        remove(.session)
        remove(.owner)
    }

    private static func read(_ item: Item) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: item.rawValue,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data
        else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func add(_ item: Item, value: String) -> Bool {
        let attributes: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: item.rawValue,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: Data(value.utf8),
        ]
        return SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess
    }

    private static func remove(_ item: Item) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: item.rawValue,
        ]
        SecItemDelete(query as CFDictionary)
    }
}

/// The folders and settings of the watch application.
enum WatchFiles {
    /// The folder of the application data, created when it does not exist.
    static func supportFolder() -> URL? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        let folder = base.appendingPathComponent("Leveret", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        } catch {
            return nil
        }
        return folder
    }

    /// The folder that holds one upload queue per account, resolved one time per process.
    ///
    /// The recordings hold heart rate, so the folder must be excluded from the backup. When Application
    /// Support cannot be excluded, the queues go to `Library/Caches`, which the system never backs up.
    /// The result is `nil` only when neither folder can be created.
    static func uploadRoot() -> URL? { resolvedUploadRoot }

    private static let resolvedUploadRoot: URL? = {
        guard let support = supportFolder(),
              let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
        else { return nil }
        return BackupExcludedFolder.resolve(
            primary: support.appendingPathComponent("upload-queues", isDirectory: true),
            fallback: caches.appendingPathComponent("Leveret/upload-queues", isDirectory: true)
        )
    }()

    /// The prepared runs and the route files. Without an application folder they stay in a temporary folder.
    static func planLibrary() -> WatchPlanLibrary {
        WatchPlanLibrary(folder: supportFolder() ?? FileManager.default.temporaryDirectory) { folder in
            _ = try? BackupExcludedFolder.markExcluded(folder)
        }
    }

    /// The folder for the copy of a recording during a transfer to the iPhone.
    static func relayFolder() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("relay", isDirectory: true)
    }

    /// The API address: the `LeveretAPIBaseURL` key of the build, or else the address of the last
    /// credential that the iPhone handed over. `nil` when the watch has neither.
    static func apiBaseURL() -> URL? {
        buildAPIBaseURL() ?? UserDefaults.standard.string(forKey: handoffServerKey).flatMap(httpURL)
    }

    /// The API address from the `LeveretAPIBaseURL` key of the Info.plist, or `nil` when the build sets none.
    static func buildAPIBaseURL() -> URL? {
        (Bundle.main.object(forInfoDictionaryKey: "LeveretAPIBaseURL") as? String).flatMap(httpURL)
    }

    /// Stores the address of an accepted credential of the iPhone, for a build without an address.
    static func storeHandoffServer(_ address: String) {
        UserDefaults.standard.set(address, forKey: handoffServerKey)
    }

    private static let handoffServerKey = "run.leveret.watch.handoffServer"

    private static func httpURL(_ text: String) -> URL? {
        guard !text.isEmpty, let url = URL(string: text), url.scheme == "https" || url.scheme == "http", url.host() != nil else {
            return nil
        }
        return url
    }
}
