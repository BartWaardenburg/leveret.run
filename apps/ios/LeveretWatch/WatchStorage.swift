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

    /// The route files of the prepared runs, or `nil` when the application folder cannot be created.
    static func routeStore() -> WatchRouteStore? {
        supportFolder().map { WatchRouteStore(directory: $0.appendingPathComponent("routes", isDirectory: true)) }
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

/// The prepared runs of the last successful fetch, in a JSON file, so the runner can start a run offline.
///
/// The file holds a `PreparedRunSet` without its routes: ``WatchRouteStore`` keeps them. A side file
/// `prepared-runs.meta.json` holds the time of the document. The watch replaces the cache with
/// a document of the iPhone only when that document is newer.
enum PreparedRunCache {
    private static let fileName = "prepared-run-set.json"
    private static let metaFileName = "prepared-runs.meta.json"
    /// The cache of a build that read `GET /runs/next`. The watch reads it until the first save.
    private static let version1FileName = "prepared-runs.json"

    private struct Meta: Codable {
        var generatedAtMs: Int64
    }

    /// Returns the cached runs, or `nil` when the watch has none.
    static func load() -> Components.Schemas.PreparedRunSet? {
        guard let folder = WatchFiles.supportFolder() else { return nil }
        for name in [fileName, version1FileName] {
            guard let data = try? Data(contentsOf: folder.appendingPathComponent(name)) else { continue }
            if let document = Components.Schemas.PreparedRunSet.decode(data, generatedAt: 0, today: WatchDay.today()) { return document }
        }
        return nil
    }

    /// The time of the cached document in milliseconds since 1970, or `nil` without a cache.
    static func generatedAtMs() -> Int64? {
        guard let folder = WatchFiles.supportFolder(),
              let data = try? Data(contentsOf: folder.appendingPathComponent(metaFileName))
        else { return nil }
        return (try? JSONDecoder().decode(Meta.self, from: data))?.generatedAtMs
    }

    /// Replaces the cached runs and their time. The writes are atomic, so a crash leaves the old file.
    static func save(_ document: Components.Schemas.PreparedRunSet, generatedAtMs: Int64) {
        var cached = document
        cached.routes = []
        guard let folder = WatchFiles.supportFolder(), let data = try? JSONEncoder().encode(cached),
              (try? data.write(to: folder.appendingPathComponent(fileName), options: .atomic)) != nil
        else { return }
        try? FileManager.default.removeItem(at: folder.appendingPathComponent(version1FileName))
        if let meta = try? JSONEncoder().encode(Meta(generatedAtMs: generatedAtMs)) {
            try? meta.write(to: folder.appendingPathComponent(metaFileName), options: .atomic)
        }
    }

    /// Removes the cached runs, for example after the watch loses its pairing.
    static func clear() {
        guard let folder = WatchFiles.supportFolder() else { return }
        for name in [fileName, version1FileName, metaFileName] {
            try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
        }
    }
}

/// The calendar day of the watch.
enum WatchDay {
    /// The day of `date` in the time zone of the watch at this moment, as `yyyy-MM-dd`.
    static func today(at date: Date = Date()) -> String {
        IsoDay.string(from: date, timeZone: .autoupdatingCurrent)
    }
}
