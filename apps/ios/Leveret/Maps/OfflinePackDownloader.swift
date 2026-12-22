import Foundation
import LeveretCore

/// What one pack download needs.
struct OfflinePackRequest: Sendable {
    let routeId: String
    let name: String
    let routeChangeSeq: Int
    let tiles: [TileCoordinate]
    let bounds: GeoBounds
    let zoomLevels: ClosedRange<Int>
    /// The tile URL template with `{z}`, `{x}` and `{y}`.
    let tileTemplate: String
    /// The glyph URL template with `{fontstack}` and `{range}`, or `nil` when the server has no labels.
    let glyphTemplate: String?
    let tilesetId: String

    var regionId: String { OfflinePackPlan.regionId(routeId: routeId) }
}

/// Downloads the tiles of one pack into the store.
///
/// Six requests run at the same time. A 200 response writes the tile, and a 204 response writes an empty tile.
/// Another status or a transport error repeats the request after 0.5 s, 1 s and 2 s, and then fails the pack.
/// A failed pack keeps its `.partial` folder, so a retry skips each tile on disk. A cancel removes the folder.
final class OfflinePackDownloader: Sendable {
    private let store: OfflineTileStore
    private let session: URLSession

    init(store: OfflineTileStore) {
        self.store = store
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpMaximumConnectionsPerHost = OfflineTileFetch.concurrentRequests
        configuration.timeoutIntervalForRequest = 30
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: configuration)
    }

    /// The states of the download of `request`. The stream ends after `downloaded` or `failed`.
    ///
    /// The download stops when the consumer stops reading the stream, and the store then removes the `.partial` folder.
    func download(_ request: OfflinePackRequest) -> AsyncStream<OfflinePackState> {
        AsyncStream { continuation in
            let task = Task {
                let final = await self.run(request) { continuation.yield($0) }
                if Task.isCancelled {
                    await self.store.discardDownload(request.regionId)
                } else if let final {
                    continuation.yield(final)
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// Runs the download and returns the last state, or `nil` after a cancel.
    private func run(_ request: OfflinePackRequest, report: @Sendable (OfflinePackState) -> Void) async -> OfflinePackState? {
        let regionId = request.regionId
        do {
            try await store.beginDownload(regionId)
        } catch {
            return .failed(reason: "No space for map tiles on this iPhone", completedTiles: 0, totalTiles: request.tiles.count)
        }
        let existing = await store.existing(regionId, tiles: request.tiles)
        var progress = OfflinePackProgress(
            totalTiles: request.tiles.count, storedTiles: existing.stored.count, emptyTiles: existing.empty.count, bytes: existing.bytes
        )
        report(progress.state)
        let missing = request.tiles.filter { !existing.stored.contains($0) && !existing.empty.contains($0) }
        let step = max(1, request.tiles.count / 100)

        await withTaskGroup(of: TileResult.self) { group in
            var queue = missing.makeIterator()
            for _ in 0..<OfflineTileFetch.concurrentRequests {
                guard let tile = queue.next() else { break }
                group.addTask { await self.fetch(tile, request: request) }
            }
            while let result = await group.next() {
                switch result {
                case let .stored(bytes): progress = progress.tileStored(bytes: bytes)
                case .empty: progress = progress.tileEmpty()
                case let .failed(reason): progress = progress.tileFailed(reason: reason)
                }
                if progress.failure != nil || Task.isCancelled {
                    group.cancelAll()
                    continue
                }
                if progress.completedTiles % step == 0 { report(progress.state) }
                if let tile = queue.next() { group.addTask { await self.fetch(tile, request: request) } }
            }
        }

        if Task.isCancelled { return nil }
        guard progress.isComplete else { return progress.state }
        let labels = await fetchGlyphs(request)
        if Task.isCancelled { return nil }
        let manifest = OfflinePackManifest(
            regionId: regionId, routeId: request.routeId, name: request.name, routeChangeSeq: request.routeChangeSeq,
            tilesetId: request.tilesetId, bounds: request.bounds, zoomLevels: request.zoomLevels, tileCount: request.tiles.count,
            emptyTileCount: progress.emptyTiles, byteCount: progress.bytes, labels: labels, downloadedAt: Date()
        )
        do {
            return .downloaded(try await store.finishDownload(manifest))
        } catch {
            return .failed(reason: "The pack was not saved", completedTiles: progress.completedTiles, totalTiles: progress.totalTiles)
        }
    }

    private enum TileResult: Sendable {
        case stored(Int)
        case empty
        case failed(String)
    }

    /// Fetches one tile with the retries, and writes it to the store.
    private func fetch(_ tile: TileCoordinate, request: OfflinePackRequest) async -> TileResult {
        let text = request.tileTemplate
            .replacingOccurrences(of: "{z}", with: "\(tile.z)")
            .replacingOccurrences(of: "{x}", with: "\(tile.x)")
            .replacingOccurrences(of: "{y}", with: "\(tile.y)")
        guard let url = URL(string: text) else { return .failed("Invalid tile address") }
        var lastReason = "No answer from the tile server"
        for attempt in 0...OfflineTileFetch.retryDelaysMs.count {
            if attempt > 0 {
                do {
                    try await Task.sleep(for: .milliseconds(OfflineTileFetch.retryDelaysMs[attempt - 1]))
                } catch {
                    return .failed("Cancelled")
                }
            }
            guard let (data, status) = await get(url) else {
                if Task.isCancelled { return .failed("Cancelled") }
                continue
            }
            switch OfflineTileFetch.outcome(status: status) {
            case .store where !data.isEmpty:
                do {
                    try await store.write(data, tile: tile, regionId: request.regionId)
                    return .stored(data.count)
                } catch {
                    return .failed("No space for map tiles on this iPhone")
                }
            case .store, .empty:
                do {
                    try await store.write(Data(), tile: tile, regionId: request.regionId)
                    return .empty
                } catch {
                    return .failed("No space for map tiles on this iPhone")
                }
            case .retry:
                lastReason = "Tile server error \(status)"
            }
        }
        return .failed(lastReason)
    }

    /// Fetches each glyph file that the shared fonts folder does not hold yet.
    /// Returns `true` when every glyph file is on this iPhone after the fetch.
    private func fetchGlyphs(_ request: OfflinePackRequest) async -> Bool {
        guard let template = request.glyphTemplate else { return false }
        for stack in MapGlyphs.fontStacks {
            for range in MapGlyphs.ranges {
                let path = "\(stack)/\(range).pbf"
                if await store.hasGlyph(path: path) { continue }
                let encoded = stack.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? stack
                let text = template.replacingOccurrences(of: "{fontstack}", with: encoded).replacingOccurrences(of: "{range}", with: range)
                guard let url = URL(string: text), let (data, status) = await get(url), status == 200, !data.isEmpty else { continue }
                try? await store.writeGlyph(data, path: path)
            }
        }
        return await store.hasAllGlyphs()
    }

    /// The body and the status of a GET, or `nil` after a transport error.
    private func get(_ url: URL) async -> (Data, Int)? {
        guard let (data, response) = try? await session.data(from: url), let http = response as? HTTPURLResponse else { return nil }
        return (data, http.statusCode)
    }
}
