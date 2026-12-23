import Foundation
import Observation

/// The files that the runner exports: route GPX files, the runs as CSV, the account data, and the downloaded recordings and archives.
///
/// Each session of an account has its own folder with a random name under the temporary folder. A sign-out, a change of
/// account and a new start of the app end the folder, and the next account writes to another one. An ended folder
/// goes after ``lifetime``, also when the runner sets the clock of the iPhone. The share sheet and AirDrop can read a file
/// after the runner left the account, and the app cannot see the end of a transfer.
@MainActor
@Observable
final class ExportFiles {
    /// The time that an ended folder stays.
    static let lifetime: TimeInterval = 60 * 60

    /// The file that marks an ended folder. Its text is the uptime at the end.
    private static let endMark = ".ended"

    @ObservationIgnored private let temporaryFolder: URL
    @ObservationIgnored private let lifetime: TimeInterval
    /// The seconds since the device started. Nobody can set this clock, and a restart of the app does not change it.
    @ObservationIgnored private let uptime: () -> TimeInterval
    private var accountFolder = UUID().uuidString
    @ObservationIgnored private var removal: Task<Void, Never>?

    private var root: URL { temporaryFolder.appendingPathComponent("exports", isDirectory: true) }

    init(
        temporaryFolder: URL = FileManager.default.temporaryDirectory, lifetime: TimeInterval = ExportFiles.lifetime,
        uptime: @escaping () -> TimeInterval = ExportFiles.deviceUptime
    ) {
        self.temporaryFolder = temporaryFolder
        self.lifetime = lifetime
        self.uptime = uptime
    }

    /// The seconds since the device started. The clock also counts while the iPhone sleeps.
    nonisolated static func deviceUptime() -> TimeInterval { TimeInterval(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)) / 1_000_000_000 }

    /// Writes one export of the present account and returns its URL.
    func write(_ data: Data, name: String) throws -> URL {
        let folder = root.appendingPathComponent(accountFolder, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent(name)
        try data.write(to: url, options: .atomic)
        return url
    }

    /// Makes a place for a download of the present account. Each download has its own folder, because two recordings can have one name.
    func reserve() throws -> URL {
        let folder = root.appendingPathComponent(accountFolder, isDirectory: true).appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appendingPathComponent(Self.partName)
    }

    /// Gives a complete download its name and returns its URL.
    func complete(_ part: URL, name: String) throws -> URL {
        let url = part.deletingLastPathComponent().appendingPathComponent(name)
        try FileManager.default.moveItem(at: part, to: url)
        return url
    }

    /// Removes a download that did not become a file.
    func discard(_ part: URL) { try? FileManager.default.removeItem(at: part.deletingLastPathComponent()) }

    private static let partName = ".part"

    /// `true` for a file of the present account. A screen offers no other file.
    func isPresent(_ url: URL) -> Bool {
        let folders = url.deletingLastPathComponent()
        return folders.lastPathComponent == accountFolder || folders.deletingLastPathComponent().lastPathComponent == accountFolder
    }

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
            let left = timeLeft(folder)
            if left <= 0 {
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

    /// The seconds that a folder stays from now. A folder without a mark ends now.
    ///
    /// A mark after the present uptime is from before a restart of the device. No transfer is active then, so the folder goes.
    private func timeLeft(_ folder: URL) -> TimeInterval {
        let mark = folder.appendingPathComponent(Self.endMark)
        let present = uptime()
        if let text = try? String(contentsOf: mark, encoding: .utf8), let end = TimeInterval(text) {
            return end <= present ? lifetime - (present - end) : 0
        }
        // Without a mark on disk, no later start knows the end of the folder, so the folder goes now.
        do { try Data(String(present).utf8).write(to: mark, options: .atomic) } catch { return 0 }
        return lifetime
    }

    private static func names(in folder: URL) -> [String] {
        (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
    }

    private static func isEarlierExport(_ name: String) -> Bool {
        name.hasSuffix(".gpx") || name == "leveret-runs.csv" || (name.hasPrefix("leveret-export-") && name.hasSuffix(".json"))
    }
}
