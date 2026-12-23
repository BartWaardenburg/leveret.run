import Foundation
import LeveretAPI
import LeveretCore
import LeveretDevice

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
