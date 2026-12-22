import Foundation
import LeveretCore

/// The owner of the packs that the phone shows and downloads.
public enum OfflinePackOwner: Hashable, Sendable {
    /// The demo, or the time after a sign-out.
    case nobody
    /// A session whose account the server has not named yet.
    case unknownAccount
    /// The account with this folder name.
    case account(String)
}

/// The offline map packs on this iPhone.
///
/// The root is `Application Support/OfflineTiles/`, and the device backup excludes it. Each account has its own
/// folder `accounts/<ownerId>/`, so a pack that the file system refuses to remove never shows for another account.
/// In that folder, a pack is the folder `<regionId>/` with `manifest.json` and one file per tile at
/// `<z>/<x>/<y>.mvt`. A download writes to
/// `<regionId>.partial/`, writes the manifest there after the last tile, and then moves the folder into
/// place in one step. So a pack folder always has its manifest and all of its tiles, and a failed save keeps
/// the earlier pack. The glyph files of the labels are shared by all packs in
/// `_shared/fonts/<fontstack>/<range>.pbf`.
///
/// ``resetForSession(_:)`` starts a new generation. Each write gives the generation of its session, and the store
/// refuses a write of an earlier generation, so a download of an earlier session writes no byte. The store reads and
/// writes packs only for a known account, so a pack never moves to another folder.
public actor OfflineTileStore {
    private static let partialSuffix = ".partial"
    private static let manifestName = "manifest.json"
    private static let sharedName = "_shared"
    private static let accountsName = "accounts"
    /// The file in a `.partial` folder with the tileset of the tiles in it.
    private static let tilesetName = ".tileset"

    /// The root folder, or `nil` when no folder that the backup excludes is usable.
    public nonisolated let root: URL?
    /// The generation of the session. Each ``resetForSession(_:)`` adds one.
    public private(set) var generation = 0
    private var owner = OfflinePackOwner.nobody

    /// A store in `root`. Without `root`, the store resolves `Application Support/OfflineTiles/`.
    public init(root: URL? = nil) {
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

    // MARK: Session

    /// Starts a new generation for the session of `owner`, and returns the generation.
    ///
    /// For an account, the store removes the folders of the other accounts. For nobody, it removes all of them. For an
    /// unknown account it removes none, because they can be of that account, and it shows none.
    /// A folder that the file system refuses to remove stays hidden, and the next call tries again.
    /// The shared glyph files hold no account data and stay.
    @discardableResult
    public func resetForSession(_ owner: OfflinePackOwner) -> Int {
        generation += 1
        self.owner = owner
        guard let root else { return generation }
        // An earlier build stored packs in the root, without a reliable owner. No account can use them.
        Self.removeItems(in: root, except: [Self.sharedName, Self.accountsName])
        let accounts = root.appendingPathComponent(Self.accountsName, isDirectory: true)
        switch owner {
        case .nobody: Self.removeItems(in: accounts, except: [])
        case .unknownAccount: break
        case let .account(id): Self.removeItems(in: accounts, except: [id])
        }
        return generation
    }

    private static func removeItems(in folder: URL, except kept: Set<String>) {
        let manager = FileManager.default
        for name in (try? manager.contentsOfDirectory(atPath: folder.path)) ?? [] where !kept.contains(name) {
            try? manager.removeItem(at: folder.appendingPathComponent(name))
        }
    }

    /// `true` when `generation` is the generation of the current session, and the account of that session is known.
    public func isCurrent(_ generation: Int) -> Bool {
        generation == self.generation && ownerFolder != nil
    }

    // MARK: Paths

    /// The folder of the packs of the account, or `nil` without a known account.
    private var ownerFolder: URL? {
        guard let root, case let .account(id) = owner, Self.isSafe(id) else { return nil }
        return root.appendingPathComponent(Self.accountsName, isDirectory: true).appendingPathComponent(id, isDirectory: true)
    }

    /// The folder of a finished pack of the account, or `nil` without a known account.
    public func packFolder(_ regionId: String) -> URL? {
        guard let ownerFolder, Self.isSafe(regionId) else { return nil }
        return ownerFolder.appendingPathComponent(regionId, isDirectory: true)
    }

    /// The folder of a running or a failed download of the account, or `nil` without a known account.
    public func partialFolder(_ regionId: String) -> URL? {
        guard let ownerFolder, Self.isSafe(regionId) else { return nil }
        return ownerFolder.appendingPathComponent(regionId + Self.partialSuffix, isDirectory: true)
    }

    /// The shared folder of the glyph files.
    public nonisolated var fontsFolder: URL? {
        root?.appendingPathComponent(Self.sharedName, isDirectory: true).appendingPathComponent("fonts", isDirectory: true)
    }

    /// The `file://` tile URL template of a finished pack.
    ///
    /// MapLibre decodes the percent escapes of a `file://` URL, so the folder path stays escaped and the tokens do not.
    public func tileTemplate(_ regionId: String) -> String? {
        packFolder(regionId).map { Self.trimmed($0.absoluteString) + "/{z}/{x}/{y}.mvt" }
    }

    /// The `file://` glyph URL template of the shared fonts.
    public nonisolated var glyphTemplate: String? {
        fontsFolder.map { Self.trimmed($0.absoluteString) + "/{fontstack}/{range}.pbf" }
    }

    // MARK: Packs

    /// The finished packs of the session, read from their manifests, each with the bytes that its folder takes on disk.
    ///
    /// Without a known account the result is empty, so the demo never shows a pack of an account.
    /// Each `.partial` folder whose region is not in `keeping` is a download that ended with the process,
    /// and the store removes it. The caller keeps the folders of running, waiting and failed downloads.
    public func packs(keeping: Set<String>) -> [OfflinePackManifest] {
        guard let folder = ownerFolder else { return [] }
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        for name in names where name.hasSuffix(Self.partialSuffix) {
            let regionId = String(name.dropLast(Self.partialSuffix.count))
            if !keeping.contains(regionId) { try? FileManager.default.removeItem(at: folder.appendingPathComponent(name)) }
        }
        let packs = names.compactMap { name -> OfflinePackManifest? in
            guard !name.hasSuffix(Self.partialSuffix), let manifest = manifest(name) else { return nil }
            return manifest.measured(byteCount: Self.allocatedBytes(folder.appendingPathComponent(name, isDirectory: true)))
        }
        return packs.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// The manifest of a finished pack of the session, or `nil`.
    public func manifest(_ regionId: String) -> OfflinePackManifest? {
        guard let folder = packFolder(regionId),
              let data = try? Data(contentsOf: folder.appendingPathComponent(Self.manifestName))
        else { return nil }
        return OfflinePackManifest.decode(data)
    }

    /// The bytes on disk of the packs of the session and of the shared glyph files.
    public func totalBytes() -> Int {
        [ownerFolder, fontsFolder].compactMap(\.self).reduce(0) { $0 + Self.allocatedBytes($1) }
    }

    /// Removes a pack and its unfinished download, and returns the freed bytes.
    public func delete(regionId: String) -> Int {
        var freed = 0
        for folder in [packFolder(regionId), partialFolder(regionId)].compactMap(\.self) {
            let bytes = Self.allocatedBytes(folder)
            if (try? FileManager.default.removeItem(at: folder)) != nil { freed += bytes }
        }
        return freed
    }

    // MARK: Download

    /// Makes the `.partial` folder of a download of `tilesetId`.
    ///
    /// A `.partial` folder of another tileset, or of an unknown tileset, holds tiles that do not match the
    /// server, so the store removes it first. A folder of the same tileset stays, so a retry skips its tiles.
    public func beginPartial(_ regionId: String, tilesetId: String, generation: Int) throws(OfflineTileStoreError) {
        guard isCurrent(generation) else { throw .staleSession }
        guard let folder = partialFolder(regionId) else { throw .unavailable }
        let manager = FileManager.default
        let marker = folder.appendingPathComponent(Self.tilesetName)
        if manager.fileExists(atPath: folder.path) {
            let stored = (try? Data(contentsOf: marker)).flatMap { String(data: $0, encoding: .utf8) }
            if stored != tilesetId { try? manager.removeItem(at: folder) }
        }
        do {
            try manager.createDirectory(at: folder, withIntermediateDirectories: true)
            try Data(tilesetId.utf8).write(to: marker, options: .atomic)
        } catch {
            throw .writeFailed
        }
    }

    /// The tiles of `tiles` that an earlier attempt left in the `.partial` folder: the stored tiles,
    /// the empty tiles and their bytes.
    public func existing(_ regionId: String, tiles: [TileCoordinate]) -> (stored: Set<TileCoordinate>, empty: Set<TileCoordinate>, bytes: Int) {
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
    ///
    /// The store refuses the write when the generation is not current, or when a cancel removed the `.partial` folder.
    public func writeTile(_ data: Data, tile: TileCoordinate, regionId: String, generation: Int) throws(OfflineTileStoreError) {
        guard isCurrent(generation) else { throw .staleSession }
        guard let folder = partialFolder(regionId) else { throw .unavailable }
        guard FileManager.default.fileExists(atPath: folder.appendingPathComponent(Self.tilesetName).path) else { throw .staleSession }
        let url = folder.appendingPathComponent(tile.path)
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: url, options: .atomic)
        } catch {
            throw .writeFailed
        }
    }

    /// Writes one glyph file to the shared fonts folder.
    public func writeGlyph(_ data: Data, path: String, generation: Int) throws(OfflineTileStoreError) {
        guard isCurrent(generation) else { throw .staleSession }
        guard let folder = fontsFolder else { throw .unavailable }
        let url = folder.appendingPathComponent(path)
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: url, options: .atomic)
        } catch {
            throw .writeFailed
        }
    }

    /// `true` when the shared fonts folder holds the glyph file of `path`.
    public func hasGlyph(path: String) -> Bool {
        guard let folder = fontsFolder else { return false }
        return FileManager.default.fileExists(atPath: folder.appendingPathComponent(path).path)
    }

    /// `true` when the shared fonts folder holds every glyph file of the style.
    public func hasAllGlyphs() -> Bool {
        MapGlyphs.paths.allSatisfy(hasGlyph(path:))
    }

    /// Writes the manifest with the measured bytes into the `.partial` folder, reads it back, and then puts the
    /// folder in the place of the pack in one step.
    ///
    /// When a step fails, the earlier pack stays as it was and the `.partial` folder keeps its tiles for a retry.
    public func commitPack(_ manifest: OfflinePackManifest, generation: Int) throws(OfflineTileStoreError) -> OfflinePackManifest {
        guard isCurrent(generation) else { throw .staleSession }
        guard let partial = partialFolder(manifest.regionId), let final = packFolder(manifest.regionId) else {
            throw .unavailable
        }
        let manager = FileManager.default
        guard manager.fileExists(atPath: partial.appendingPathComponent(Self.tilesetName).path) else { throw .staleSession }
        let measured = manifest.measured(byteCount: Self.allocatedBytes(partial))
        let manifestURL = partial.appendingPathComponent(Self.manifestName)
        do {
            try measured.encoded().write(to: manifestURL, options: .atomic)
        } catch {
            throw .writeFailed
        }
        guard let data = try? Data(contentsOf: manifestURL), OfflinePackManifest.decode(data) == measured else {
            throw .writeFailed
        }
        do {
            if manager.fileExists(atPath: final.path) {
                _ = try manager.replaceItemAt(final, withItemAt: partial)
            } else {
                try manager.moveItem(at: partial, to: final)
            }
        } catch {
            throw .writeFailed
        }
        return measured
    }

    /// Removes the `.partial` folder of a cancelled download of the current session.
    public func discardPartial(_ regionId: String, generation: Int) {
        guard isCurrent(generation), let folder = partialFolder(regionId) else { return }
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

    /// `true` for a region or an owner identifier that is one safe folder name.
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
public enum OfflineTileStoreError: Error, Hashable, Sendable {
    /// No folder that the backup excludes is usable, or the region identifier is not a safe folder name.
    case unavailable
    /// The write belongs to an earlier session, or a cancel removed its download.
    case staleSession
    /// The file system refused the write, for example because the disk is full.
    case writeFailed
}
