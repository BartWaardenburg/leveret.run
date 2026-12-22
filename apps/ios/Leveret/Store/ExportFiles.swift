import Foundation
import Observation

/// The files that the runner exports: route GPX files, the runs as CSV and the account archive.
///
/// Each session of an account has its own folder with a random name under the temporary folder. A sign-out, a change of
/// account and a new start of the app end the folder, and the next account writes to another one. An ended folder
/// goes after ``lifetime``, also when the runner sets the clock of the iPhone. The share sheet and AirDrop can read a file after the runner left the account, and the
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
    /// The seconds on a clock that nobody can set.
    @ObservationIgnored private let uptime: () -> TimeInterval
    /// The uptime at which each ended folder goes.
    @ObservationIgnored private var removalTimes: [String: TimeInterval] = [:]
    private var accountFolder = UUID().uuidString
    @ObservationIgnored private var removal: Task<Void, Never>?

    private var root: URL { temporaryFolder.appendingPathComponent("exports", isDirectory: true) }

    init(
        temporaryFolder: URL = FileManager.default.temporaryDirectory, lifetime: TimeInterval = ExportFiles.lifetime,
        now: @escaping () -> Date = { Date() }, uptime: @escaping () -> TimeInterval = ExportFiles.continuousUptime
    ) {
        self.temporaryFolder = temporaryFolder
        self.lifetime = lifetime
        self.now = now
        self.uptime = uptime
    }

    private nonisolated static let started = ContinuousClock.now

    /// The seconds since the first call. The clock also counts while the iPhone sleeps.
    nonisolated static func continuousUptime() -> TimeInterval { (ContinuousClock.now - started) / .seconds(1) }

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
            let removalTime = removalTimes[name] ?? uptime() + timeLeft(folder)
            removalTimes[name] = removalTime
            let left = removalTime - uptime()
            if left <= 0 {
                try? manager.removeItem(at: folder)
                removalTimes[name] = nil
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

    /// The seconds that a folder stays from now. A folder without a mark ends now, and so does a folder with a mark
    /// after now: the runner then set the clock back, and the real end is not known.
    private func timeLeft(_ folder: URL) -> TimeInterval {
        let mark = folder.appendingPathComponent(Self.endMark).path
        let manager = FileManager.default
        // The disk can round the date of the mark up.
        if let end = try? manager.attributesOfItem(atPath: mark)[.modificationDate] as? Date, end <= now() + 1 {
            return lifetime - now().timeIntervalSince(end)
        }
        // Without a mark on disk, the next start has no end for the folder, so the folder goes now.
        return manager.createFile(atPath: mark, contents: nil, attributes: [.modificationDate: now()]) ? lifetime : 0
    }

    private static func names(in folder: URL) -> [String] {
        (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
    }

    private static func isEarlierExport(_ name: String) -> Bool {
        name.hasSuffix(".gpx") || name == "leveret-runs.csv" || (name.hasPrefix("leveret-export-") && name.hasSuffix(".json"))
    }
}
