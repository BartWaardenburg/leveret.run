import Foundation
import UIKit

/// The files that the runner exports: route GPX files, the runs as CSV and the account archive.
///
/// Each account has its own folder under the temporary folder. The files go at a sign-out and at a change of account.
/// While a share sheet is open, its file stays, and the removal waits until the sheet closes.
@MainActor
final class ExportFiles {
    private let temporaryFolder: URL
    private let isSharing: @MainActor () -> Bool
    private let checkInterval: Duration
    private var accountFolder = UUID().uuidString
    private var removal: Task<Void, Never>?

    private var root: URL { temporaryFolder.appendingPathComponent("exports", isDirectory: true) }

    init(
        temporaryFolder: URL = FileManager.default.temporaryDirectory,
        isSharing: @escaping @MainActor () -> Bool = ExportFiles.showsShareSheet,
        checkInterval: Duration = .seconds(1)
    ) {
        self.temporaryFolder = temporaryFolder
        self.isSharing = isSharing
        self.checkInterval = checkInterval
    }

    /// Writes one export of the present account and returns its URL.
    func write(_ data: Data, name: String) throws -> URL {
        let folder = root.appendingPathComponent(accountFolder, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent(name)
        try data.write(to: url, options: .atomic)
        return url
    }

    /// Removes the exports of the present account. The next account writes to a new folder.
    func accountWillChange() {
        accountFolder = UUID().uuidString
        removeEarlier()
    }

    /// Removes each export that is not of the present account, also the files of an earlier launch.
    func removeEarlier() {
        removal?.cancel()
        guard isSharing() else { return removeEarlierNow() }
        removal = Task { [weak self, checkInterval] in
            while self?.isSharing() == true {
                do { try await Task.sleep(for: checkInterval) } catch { return }
            }
            self?.removeEarlierNow()
        }
    }

    private func removeEarlierNow() {
        let manager = FileManager.default
        for name in Self.names(in: root) where name != accountFolder {
            try? manager.removeItem(at: root.appendingPathComponent(name))
        }
        // An earlier build wrote its exports directly in the temporary folder.
        for name in Self.names(in: temporaryFolder) where Self.isEarlierExport(name) {
            try? manager.removeItem(at: temporaryFolder.appendingPathComponent(name))
        }
    }

    private static func names(in folder: URL) -> [String] {
        (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
    }

    private static func isEarlierExport(_ name: String) -> Bool {
        name.hasSuffix(".gpx") || name == "leveret-runs.csv" || (name.hasPrefix("leveret-export-") && name.hasSuffix(".json"))
    }

    /// `true` while a window of the app shows the share sheet of the system.
    static func showsShareSheet() -> Bool {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        return windows.contains { window in
            var controller = window.rootViewController
            while let current = controller {
                if current is UIActivityViewController { return true }
                controller = current.presentedViewController
            }
            return false
        }
    }
}
