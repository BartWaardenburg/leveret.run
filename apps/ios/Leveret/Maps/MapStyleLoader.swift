import Foundation
import LeveretCore
import LeveretDevice

/// Where the map reads its tiles.
enum MapTileSource: Hashable, Sendable {
    /// The tiles of the server, with the glyph template when the server has labels.
    case online(tiles: String, glyphs: String?)
    /// A pack on this iPhone. MapLibre then reads only local files.
    case pack(OfflinePackManifest)
}

/// A map style file for one tile source, and the box that keeps the camera inside a pack.
struct ResolvedMapStyle: Hashable, Sendable {
    let url: URL
    /// The bounds of the pack, or `nil` for online tiles.
    let packBounds: GeoBounds?
    let scheme: MapScheme
}

/// Writes the map style of the bundle with the tile and glyph templates of a source.
enum MapStyleLoader {
    /// The style file of `source` in the colours of `scheme`, in the caches folder, or `nil` when the bundle style or the folder is not usable.
    ///
    /// A pack gets `file://` templates for its tiles and the shared glyph files. Without glyph files the style
    /// has no labels, so MapLibre asks for no file outside the pack.
    static func style(for source: MapTileSource, store: OfflineTileStore, scheme: MapScheme) async -> ResolvedMapStyle? {
        let tiles: String
        let glyphs: String?
        let bounds: GeoBounds?
        switch source {
        case let .online(onlineTiles, onlineGlyphs):
            tiles = onlineTiles
            glyphs = onlineGlyphs
            bounds = nil
        case let .pack(manifest):
            guard let template = await store.tileTemplate(manifest.regionId) else { return nil }
            tiles = template
            let hasGlyphs = await store.hasAllGlyphs()
            glyphs = manifest.labels && hasGlyphs ? store.glyphTemplate : nil
            bounds = manifest.bounds
        }
        guard
            let bundled = Bundle.main.url(forResource: "leveret-map-style-\(scheme.rawValue)", withExtension: "json"),
            let data = try? Data(contentsOf: bundled),
            let resolved = OfflineMapStyle.resolve(data, tiles: tiles, glyphs: glyphs),
            let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
        else { return nil }
        let folder = caches.appendingPathComponent("MapStyles", isDirectory: true)
        let url = folder.appendingPathComponent(String(SHA256.hex(resolved).prefix(24)) + ".json")
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            if !FileManager.default.fileExists(atPath: url.path) { try resolved.write(to: url, options: .atomic) }
        } catch {
            return nil
        }
        return ResolvedMapStyle(url: url, packBounds: bounds, scheme: scheme)
    }
}
