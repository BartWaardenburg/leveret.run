import Foundation
import LeveretCore

/// What one pack download needs.
public struct OfflinePackRequest: Sendable {
    public let routeId: String
    public let name: String
    public let routeChangeSeq: Int
    public let tiles: [TileCoordinate]
    public let bounds: GeoBounds
    public let zoomLevels: ClosedRange<Int>
    /// The tile URL template with `{z}`, `{x}` and `{y}`.
    public let tileTemplate: String
    /// The glyph URL template with `{fontstack}` and `{range}`, or `nil` when the server has no labels.
    public let glyphTemplate: String?
    public let tilesetId: String
    /// `true` when the download may use only a network that is not expensive, for example Wi-Fi.
    public let wifiOnly: Bool
    /// The session generation of the tile store at the start of the download.
    public let generation: Int

    public init(
        routeId: String, name: String, routeChangeSeq: Int, tiles: [TileCoordinate], bounds: GeoBounds,
        zoomLevels: ClosedRange<Int>, tileTemplate: String, glyphTemplate: String?, tilesetId: String,
        wifiOnly: Bool, generation: Int
    ) {
        self.routeId = routeId
        self.name = name
        self.routeChangeSeq = routeChangeSeq
        self.tiles = tiles
        self.bounds = bounds
        self.zoomLevels = zoomLevels
        self.tileTemplate = tileTemplate
        self.glyphTemplate = glyphTemplate
        self.tilesetId = tilesetId
        self.wifiOnly = wifiOnly
        self.generation = generation
    }

    public var regionId: String { OfflinePackPlan.regionId(routeId: routeId) }
}

/// Downloads the tiles of one pack into the store.
///
/// Six requests run at the same time. A 200 response writes the tile, and a 204 response writes an empty tile.
/// Another status or a transport error repeats the request after 0.5 s, 1 s and 2 s, and then fails the pack.
/// A failed pack keeps its `.partial` folder, so a retry skips each tile on disk.
///
/// A Wi-Fi-only download uses a session that refuses an expensive or a constrained network. When the system
/// refuses a request for that reason, the download stops with ``OfflinePackState/waitingForWiFi`` and keeps
/// its tiles.
public final class OfflinePackDownloader: Sendable {
    private let store: OfflineTileStore
    private let session: URLSession
    private let wifiSession: URLSession

    /// A downloader that writes to `store`. A test gives `protocolClasses` to answer the requests.
    public init(store: OfflineTileStore, protocolClasses: [AnyClass]? = nil) {
        self.store = store
        session = URLSession(configuration: Self.configuration(wifiOnly: false, protocolClasses: protocolClasses))
        wifiSession = URLSession(configuration: Self.configuration(wifiOnly: true, protocolClasses: protocolClasses))
    }

    /// The session configuration of a download. A Wi-Fi-only download refuses an expensive and a constrained network.
    public static func configuration(wifiOnly: Bool, protocolClasses: [AnyClass]? = nil) -> URLSessionConfiguration {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpMaximumConnectionsPerHost = OfflineTileFetch.concurrentRequests
        configuration.timeoutIntervalForRequest = 30
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.allowsExpensiveNetworkAccess = !wifiOnly
        configuration.allowsConstrainedNetworkAccess = !wifiOnly
        if let protocolClasses { configuration.protocolClasses = protocolClasses }
        return configuration
    }

    /// The states of the download of `request`. The stream ends after `downloaded`, `failed` or `waitingForWiFi`.
    ///
    /// The download stops when the consumer stops reading the stream. The `.partial` folder then stays, so a
    /// download that waits for Wi-Fi goes on from its tiles. A cancel by the runner removes the folder through the store.
    public func download(_ request: OfflinePackRequest) -> AsyncStream<OfflinePackState> {
        AsyncStream { continuation in
            let task = Task {
                if let final = await self.run(request, report: { continuation.yield($0) }), !Task.isCancelled {
                    continuation.yield(final)
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// Runs the download and returns the last state, or `nil` after a cancel or for an earlier session.
    private func run(_ request: OfflinePackRequest, report: @Sendable (OfflinePackState) -> Void) async -> OfflinePackState? {
        let regionId = request.regionId
        if Task.isCancelled { return nil }
        do {
            try await store.beginPartial(regionId, tilesetId: request.tilesetId, generation: request.generation)
        } catch {
            if error == .staleSession { return nil }
            return .failed(reason: "No space for map tiles on this iPhone", completedTiles: 0, totalTiles: request.tiles.count)
        }
        let existing = await store.existing(regionId, tiles: request.tiles)
        var progress = OfflinePackProgress(
            totalTiles: request.tiles.count, storedTiles: existing.stored.count, emptyTiles: existing.empty.count, bytes: existing.bytes
        )
        report(progress.state)
        let missing = request.tiles.filter { !existing.stored.contains($0) && !existing.empty.contains($0) }
        let step = max(1, request.tiles.count / 100)
        var stop: TileResult?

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
                case .expensiveNetwork, .stale: if stop == nil { stop = result }
                }
                if progress.failure != nil || stop != nil || Task.isCancelled {
                    group.cancelAll()
                    continue
                }
                if progress.completedTiles % step == 0 { report(progress.state) }
                if let tile = queue.next() { group.addTask { await self.fetch(tile, request: request) } }
            }
        }

        if Task.isCancelled { return nil }
        switch stop {
        case .stale: return nil
        case .expensiveNetwork: return .waitingForWiFi
        default: break
        }
        guard progress.isComplete else { return progress.state }
        let labels = await fetchGlyphs(request)
        if Task.isCancelled { return nil }
        let manifest = OfflinePackManifest(
            regionId: regionId, routeId: request.routeId, name: request.name, routeChangeSeq: request.routeChangeSeq,
            tilesetId: request.tilesetId, bounds: request.bounds, zoomLevels: request.zoomLevels, tileCount: request.tiles.count,
            emptyTileCount: progress.emptyTiles, byteCount: progress.bytes, labels: labels, downloadedAt: Date()
        )
        do {
            return .downloaded(try await store.commitPack(manifest, generation: request.generation))
        } catch {
            if error == .staleSession { return nil }
            return .failed(reason: "The pack was not saved", completedTiles: progress.completedTiles, totalTiles: progress.totalTiles)
        }
    }

    private enum TileResult: Sendable {
        case stored(Int)
        case empty
        case failed(String)
        /// The system refused the request because the network is expensive or constrained.
        case expensiveNetwork
        /// The store refused the write: the session ended or the runner cancelled the download.
        case stale
    }

    /// The answer of one GET.
    private enum Response: Sendable {
        case answer(Data, Int)
        case transportError
        /// The Wi-Fi-only session refused the request on an expensive or a constrained network.
        case expensiveNetwork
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
            let data: Data
            let status: Int
            switch await get(url, wifiOnly: request.wifiOnly) {
            case .expensiveNetwork: return .expensiveNetwork
            case .transportError:
                if Task.isCancelled { return .failed("Cancelled") }
                continue
            case let .answer(body, code):
                data = body
                status = code
            }
            switch OfflineTileFetch.outcome(status: status) {
            case .store where !data.isEmpty:
                return await write(data, tile: tile, request: request) ?? .stored(data.count)
            case .store, .empty:
                return await write(Data(), tile: tile, request: request) ?? .empty
            case .retry:
                lastReason = "Tile server error \(status)"
            }
        }
        return .failed(lastReason)
    }

    /// Writes one tile, and returns `nil` after a good write or the result of a refused write.
    private func write(_ data: Data, tile: TileCoordinate, request: OfflinePackRequest) async -> TileResult? {
        do {
            try await store.writeTile(data, tile: tile, regionId: request.regionId, generation: request.generation)
            return nil
        } catch {
            return error == .staleSession ? .stale : .failed("No space for map tiles on this iPhone")
        }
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
                guard let url = URL(string: text),
                      case let .answer(data, status) = await get(url, wifiOnly: request.wifiOnly),
                      status == 200, !data.isEmpty
                else { continue }
                try? await store.writeGlyph(data, path: path, generation: request.generation)
            }
        }
        return await store.hasAllGlyphs()
    }

    /// The body and the status of a GET, or the reason that no answer came.
    private func get(_ url: URL, wifiOnly: Bool) async -> Response {
        do {
            let (data, response) = try await (wifiOnly ? wifiSession : session).data(from: url)
            guard let http = response as? HTTPURLResponse else { return .transportError }
            return .answer(data, http.statusCode)
        } catch let error as URLError {
            switch error.networkUnavailableReason {
            case .expensive?, .constrained?: return wifiOnly ? .expensiveNetwork : .transportError
            default: return .transportError
            }
        } catch {
            return .transportError
        }
    }
}
