import Foundation
import LeveretAPI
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

    /// The folder that holds one upload queue per account, created when it does not exist.
    static func uploadRoot() -> URL? {
        supportFolder()?.appendingPathComponent("upload-queues", isDirectory: true)
    }

    /// The API address from the `LeveretAPIBaseURL` key of the Info.plist, or `nil` when the build sets none.
    static func apiBaseURL() -> URL? {
        guard let text = Bundle.main.object(forInfoDictionaryKey: "LeveretAPIBaseURL") as? String,
              !text.isEmpty,
              let url = URL(string: text),
              url.scheme == "https" || url.scheme == "http"
        else { return nil }
        return url
    }
}

/// The prepared runs of the last successful fetch, in a JSON file, so the runner can start a run offline.
enum PreparedRunCache {
    private static let fileName = "prepared-runs.json"

    /// Returns the cached runs, or `nil` when the watch has none.
    static func load() -> Components.Schemas.PreparedRuns? {
        guard let folder = WatchFiles.supportFolder(),
              let data = try? Data(contentsOf: folder.appendingPathComponent(fileName))
        else { return nil }
        return try? JSONDecoder().decode(Components.Schemas.PreparedRuns.self, from: data)
    }

    /// Replaces the cached runs. The write is atomic, so a crash leaves the old file.
    static func save(_ runs: Components.Schemas.PreparedRuns) {
        guard let folder = WatchFiles.supportFolder(), let data = try? JSONEncoder().encode(runs) else { return }
        try? data.write(to: folder.appendingPathComponent(fileName), options: .atomic)
    }

    /// Removes the cached runs, for example after the watch loses its pairing.
    static func clear() {
        guard let folder = WatchFiles.supportFolder() else { return }
        try? FileManager.default.removeItem(at: folder.appendingPathComponent(fileName))
    }
}
