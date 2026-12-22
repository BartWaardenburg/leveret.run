import Foundation
import Observation

/// The files that the runner exports: route GPX files, the runs as CSV and the account archive.
///
/// Each session of an account has its own folder with a random name under the temporary folder. A sign-out, a change of
/// account and a new start of the app end the folder, and the next account writes to another one. An ended folder
/// goes after ``lifetime``. The share sheet and AirDrop can read a file after the runner left the account, and the
/// app cannot see the end of a transfer.
@MainActor
@Observable
final class ExportFiles {
    /// The time that an ended folder stays.
    static let lifetime: TimeInterval = 60 * 60

    /// The file that marks an ended folder. Its modification date is the end.
    private static let endMark = ".ended"

    @ObservationIgnored private let temporaryFolder: URL
    @ObservationIgnored private let lifetime: TimeInterval
    @ObservationIgnored private let now: () -> Date
    private var accountFolder = UUID().uuidString
    @ObservationIgnored private var removal: Task<Void, Never>?

    private var root: URL { temporaryFolder.appendingPathComponent("exports", isDirectory: true) }

    init(
        temporaryFolder: URL = FileManager.default.temporaryDirectory, lifetime: TimeInterval = ExportFiles.lifetime,
        now: @escaping () -> Date = { Date() }
    ) {
        self.temporaryFolder = temporaryFolder
        self.lifetime = lifetime
        self.now = now
    }

    /// Writes one export of the present account and returns its URL.
    func write(_ data: Data, name: String) throws -> URL {
        let folder = root.appendingPathComponent(accountFolder, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent(name)
        try data.write(to: url, options: .atomic)
        return url
    }

    /// `true` for a file of the present account. A screen offers no other file.
    func isPresent(_ url: URL) -> Bool { url.deletingLastPathComponent().lastPathComponent == accountFolder }

    /// Ends the folder of the present account. The next account writes to a new folder.
    func accountWillChange() {
        accountFolder = UUID().uuidString
        removeEarlier()
    }

    /// Ends each folder of an earlier account or launch, and removes the folders that ended more than ``lifetime`` ago.
    ///
    /// While the app runs, it removes the other ones at their time. Else the next start removes them.
    func removeEarlier() {
        removal?.cancel()
        removal = nil
        let manager = FileManager.default
        var nextWait: TimeInterval?
        for name in Self.names(in: root) where name != accountFolder {
            let folder = root.appendingPathComponent(name)
            let left = lifetime - now().timeIntervalSince(end(of: folder))
            // A clock that went back gives a longer rest than the lifetime.
            if left <= 0 || left > lifetime + 1 {
                try? manager.removeItem(at: folder)
            } else {
                nextWait = min(nextWait ?? left, left)
            }
        }
        // An earlier build wrote its exports directly in the temporary folder.
        for name in Self.names(in: temporaryFolder) where Self.isEarlierExport(name) {
            try? manager.removeItem(at: temporaryFolder.appendingPathComponent(name))
        }
        guard let nextWait else { return }
        removal = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(nextWait)) } catch { return }
            self?.removeEarlier()
        }
    }

    /// The end of a folder. A folder without a mark ends now.
    private func end(of folder: URL) -> Date {
        let mark = folder.appendingPathComponent(Self.endMark).path
        let manager = FileManager.default
        if let date = try? manager.attributesOfItem(atPath: mark)[.modificationDate] as? Date { return date }
        let date = now()
        // Without a mark on disk, the next start has no end for the folder, so the folder goes now.
        guard manager.createFile(atPath: mark, contents: nil, attributes: [.modificationDate: date]) else { return .distantPast }
        return date
    }

    private static func names(in folder: URL) -> [String] {
        (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
    }

    private static func isEarlierExport(_ name: String) -> Bool {
        name.hasSuffix(".gpx") || name == "leveret-runs.csv" || (name.hasPrefix("leveret-export-") && name.hasSuffix(".json"))
    }
}
