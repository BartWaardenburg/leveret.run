import Foundation

/// A folder for health and run data that the device backup never copies (App Store Review Guideline 5.1.3).
///
/// The recordings and the Apple Health ledger hold heart rate and locations. A folder gets these files only
/// after the file system confirms that the backup excludes it.
public enum BackupExcludedFolder {
    /// Marks a folder as excluded from the backup, and returns the value that the file system reads back.
    public typealias Exclude = (URL) throws -> Bool

    /// Returns `primary` when the file system confirms that the backup excludes it.
    ///
    /// When the exclusion of `primary` fails, or does not read back as `true`, the result is `fallback`,
    /// and the files of `primary` move there. The caller gives a `fallback` in a location that the system
    /// never backs up, for example `Library/Caches`. When `primary` is excluded again later, the files of
    /// `fallback` move back to `primary`, so the data stays in one folder.
    ///
    /// Call this function one time per process for a folder, before the folder gets data. The result is
    /// `nil` when no folder is usable. The caller then writes no health or run data.
    public static func resolve(primary: URL, fallback: URL, exclude: Exclude = markExcluded) -> URL? {
        let manager = FileManager.default
        if (try? manager.createDirectory(at: primary, withIntermediateDirectories: true)) != nil,
           (try? exclude(primary)) == true {
            moveContents(of: fallback, to: primary)
            return primary
        }
        guard (try? manager.createDirectory(at: fallback, withIntermediateDirectories: true)) != nil else { return nil }
        // The system never backs up the fallback location. The mark is an extra safeguard.
        _ = try? exclude(fallback)
        moveContents(of: primary, to: fallback)
        return fallback
    }

    /// Sets `isExcludedFromBackup` on `folder`, and reads the value back from the file system.
    public static func markExcluded(_ folder: URL) throws -> Bool {
        var url = folder
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
        url.removeAllCachedResourceValues()
        return try url.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true
    }

    /// Moves each item of `source` into `target`. A folder that is in both gets the items of the source folder.
    /// A file that is in both stays in `source`, so no move replaces data.
    private static func moveContents(of source: URL, to target: URL) {
        let manager = FileManager.default
        guard let names = try? manager.contentsOfDirectory(atPath: source.path) else { return }
        for name in names {
            let from = source.appendingPathComponent(name)
            let to = target.appendingPathComponent(name)
            var targetIsFolder: ObjCBool = false
            if manager.fileExists(atPath: to.path, isDirectory: &targetIsFolder) {
                if targetIsFolder.boolValue { moveContents(of: from, to: to) }
            } else {
                try? manager.moveItem(at: from, to: to)
            }
        }
    }
}
