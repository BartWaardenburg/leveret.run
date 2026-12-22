import Foundation
import LeveretCore
import LeveretDevice

/// The offline map packs on this iPhone.
///
/// The root is `Application Support/OfflineTiles/`, and the device backup excludes it. A pack is the folder
/// `<regionId>/` with `manifest.json` and one file per tile at `<z>/<x>/<y>.mvt`. A download writes to
/// `<regionId>.partial/`, renames the folder after the last tile, and then writes the manifest, so a pack
/// with a manifest always has all of its tiles. The glyph files of the labels are shared by all packs in
/// `_shared/fonts/<fontstack>/<range>.pbf`.
actor OfflineTileStore {
    private static let partialSuffix = ".partial"
    private static let manifestName = "manifest.json"
    private static let sharedName = "_shared"

    /// The root folder, or `nil` when no folder that the backup excludes is usable.
    nonisolated let root: URL?

    /// A store in `root`. Without `root`, the store resolves `Application Support/OfflineTiles/`.
    init(root: URL? = nil) {
        if let root {
            self.root = root
            try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            _ = try? BackupExcludedFolder.markExcluded(root)
        } else {
            let manager = FileManager.default
            let support = manager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            let caches = manager.urls(for: .cachesDirectory, in: .userDomainMask).first
            if let support, let caches {
                self.root = BackupExcludedFolder.resolve(
                    primary: support.appendingPathComponent("OfflineTiles", isDirectory: true),
                    fallback: caches.appendingPathComponent("OfflineTiles", isDirectory: true)
                )
            } else {
                self.root = nil
            }
        }
    }

    // MARK: Paths

    /// The folder of a finished pack.
    nonisolated func packFolder(_ regionId: String) -> URL? {
        guard let root, Self.isSafe(regionId) else { return nil }
        return root.appendingPathComponent(regionId, isDirectory: true)
    }

    /// The folder of a running or a failed download.
    nonisolated func partialFolder(_ regionId: String) -> URL? {
        guard let root, Self.isSafe(regionId) else { return nil }
        return root.appendingPathComponent(regionId + Self.partialSuffix, isDirectory: true)
    }

    /// The shared folder of the glyph files.
    nonisolated var fontsFolder: URL? {
        root?.appendingPathComponent(Self.sharedName, isDirectory: true).appendingPathComponent("fonts", isDirectory: true)
    }

    /// The `file://` tile URL template of a finished pack.
    ///
    /// MapLibre decodes the percent escapes of a `file://` URL, so the folder path stays escaped and the tokens do not.
    nonisolated func tileTemplate(_ regionId: String) -> String? {
        packFolder(regionId).map { Self.trimmed($0.absoluteString) + "/{z}/{x}/{y}.mvt" }
    }

    /// The `file://` glyph URL template of the shared fonts.
    nonisolated var glyphTemplate: String? {
        fontsFolder.map { Self.trimmed($0.absoluteString) + "/{fontstack}/{range}.pbf" }
    }

    // MARK: Packs

    /// The finished packs, read from their manifests, each with the bytes that its folder takes on disk.
    ///
    /// Each `.partial` folder whose region is not in `keeping` is a download that ended with the process,
    /// and the store removes it. The caller keeps the folders of running, waiting and failed downloads.
    func packs(keeping: Set<String>) -> [OfflinePackManifest] {
        guard let root, let names = try? FileManager.default.contentsOfDirectory(atPath: root.path) else { return [] }
        for name in names where name.hasSuffix(Self.partialSuffix) {
            let regionId = String(name.dropLast(Self.partialSuffix.count))
            if !keeping.contains(regionId) { try? FileManager.default.removeItem(at: root.appendingPathComponent(name)) }
        }
        return finishedPacks()
    }

    /// The finished packs, without a change to the `.partial` folders.
    private func finishedPacks() -> [OfflinePackManifest] {
        guard let root, let names = try? FileManager.default.contentsOfDirectory(atPath: root.path) else { return [] }
        let packs = names.compactMap { name -> OfflinePackManifest? in
            guard !name.hasSuffix(Self.partialSuffix), name != Self.sharedName, let manifest = manifest(name) else { return nil }
            return manifest.measured(byteCount: Self.allocatedBytes(root.appendingPathComponent(name, isDirectory: true)))
        }
        return packs.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// The manifest of a finished pack, or `nil`.
    func manifest(_ regionId: String) -> OfflinePackManifest? {
        guard let folder = packFolder(regionId),
              let data = try? Data(contentsOf: folder.appendingPathComponent(Self.manifestName))
        else { return nil }
        return OfflinePackManifest.decode(data)
    }

    /// The bytes of all packs and the shared glyph files on disk.
    func totalBytes() -> Int {
        root.map(Self.allocatedBytes) ?? 0
    }

    /// Removes a pack and its unfinished download, and returns the freed bytes.
    func delete(regionId: String) -> Int {
        var freed = 0
        for folder in [packFolder(regionId), partialFolder(regionId)].compactMap(\.self) {
            let bytes = Self.allocatedBytes(folder)
            if (try? FileManager.default.removeItem(at: folder)) != nil { freed += bytes }
        }
        return freed
    }

    // MARK: Download

    /// The tiles of `tiles` that an earlier attempt left in the `.partial` folder: the stored tiles,
    /// the empty tiles and their bytes.
    func existing(_ regionId: String, tiles: [TileCoordinate]) -> (stored: Set<TileCoordinate>, empty: Set<TileCoordinate>, bytes: Int) {
        guard let folder = partialFolder(regionId) else { return ([], [], 0) }
        var stored = Set<TileCoordinate>()
        var empty = Set<TileCoordinate>()
        var bytes = 0
        for tile in tiles {
            let url = folder.appendingPathComponent(tile.path)
            guard let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize else { continue }
            if size == 0 {
                empty.insert(tile)
            } else {
                stored.insert(tile)
                bytes += size
            }
        }
        return (stored, empty, bytes)
    }

    /// Writes one tile to the `.partial` folder. An empty tile is an empty file, so MapLibre reads an empty tile
    /// and a retry skips it.
    func write(_ data: Data, tile: TileCoordinate, regionId: String) throws {
        guard let folder = partialFolder(regionId) else { throw OfflineTileStoreError.unavailable }
        let url = folder.appendingPathComponent(tile.path)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }

    /// Writes one glyph file to the shared fonts folder.
    func writeGlyph(_ data: Data, path: String) throws {
        guard let folder = fontsFolder else { throw OfflineTileStoreError.unavailable }
        let url = folder.appendingPathComponent(path)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }

    /// `true` when the shared fonts folder holds the glyph file of `path`.
    func hasGlyph(path: String) -> Bool {
        guard let folder = fontsFolder else { return false }
        return FileManager.default.fileExists(atPath: folder.appendingPathComponent(path).path)
    }

    /// `true` when the shared fonts folder holds every glyph file of the style.
    func hasAllGlyphs() -> Bool {
        MapGlyphs.paths.allSatisfy(hasGlyph(path:))
    }

    /// Makes the `.partial` folder of a download.
    func beginDownload(_ regionId: String) throws {
        guard let folder = partialFolder(regionId) else { throw OfflineTileStoreError.unavailable }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    /// Replaces the pack with the `.partial` folder, then writes the manifest with the measured bytes.
    func finishDownload(_ manifest: OfflinePackManifest) throws -> OfflinePackManifest {
        guard let partial = partialFolder(manifest.regionId), let final = packFolder(manifest.regionId) else {
            throw OfflineTileStoreError.unavailable
        }
        let manager = FileManager.default
        if manager.fileExists(atPath: final.path) { try manager.removeItem(at: final) }
        try manager.moveItem(at: partial, to: final)
        let measured = manifest.measured(byteCount: Self.allocatedBytes(final))
        try measured.encoded().write(to: final.appendingPathComponent(Self.manifestName), options: .atomic)
        return measured
    }

    /// Removes the `.partial` folder of a cancelled download.
    func discardDownload(_ regionId: String) {
        guard let folder = partialFolder(regionId) else { return }
        try? FileManager.default.removeItem(at: folder)
    }

    // MARK: Helpers

    /// The sum of `totalFileAllocatedSize` over the files under `folder`: the bytes that the files take on disk.
    private static func allocatedBytes(_ folder: URL) -> Int {
        let keys: [URLResourceKey] = [.totalFileAllocatedSizeKey, .fileAllocatedSizeKey, .isRegularFileKey]
        guard let enumerator = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: keys) else { return 0 }
        var total = 0
        for case let url as URL in enumerator {
            guard let values = try? url.resourceValues(forKeys: Set(keys)), values.isRegularFile == true else { continue }
            total += values.totalFileAllocatedSize ?? values.fileAllocatedSize ?? 0
        }
        return total
    }

    /// `true` for a region identifier that is one safe folder name.
    private static func isSafe(_ regionId: String) -> Bool {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        return !regionId.isEmpty && regionId != sharedName && regionId.unicodeScalars.allSatisfy { allowed.contains($0) }
    }

    private static func trimmed(_ text: String) -> String {
        var result = text
        while result.hasSuffix("/") { result.removeLast() }
        return result
    }
}

/// A failure of the offline tile store.
enum OfflineTileStoreError: Error {
    /// No folder that the backup excludes is usable, or the region identifier is not a safe folder name.
    case unavailable
}
