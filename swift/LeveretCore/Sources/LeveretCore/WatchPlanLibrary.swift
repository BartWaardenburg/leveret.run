import Foundation

/// The files of the plan on the watch: the prepared runs, their order and the route files.
///
/// The actor does each check, write and listing away from the main actor, because the main actor records the run.
/// The content of the plan is opaque JSON here. The caller decodes it.
///
/// Each call has an `epoch`. The caller raises it when the plan must go away. The library then removes the files
/// at the first call with the new epoch, and refuses a late call with an old one. So an answer for the account
/// that left never writes its plan again, whatever the order of the calls.
public actor WatchPlanLibrary {
    /// The largest plan that the library reads. A context of the phone is below 64 KB.
    public static let maximumPlanBytes = 1024 * 1024

    private static let planName = "prepared-run-set.json"
    private static let orderName = "prepared-runs.meta.json"
    /// The plan of a build that read `GET /runs/next`. The library reads it until the first write.
    private static let version1Name = "prepared-runs.json"

    /// The files at the launch of the application.
    public struct Held: Sendable {
        /// The JSON of each plan file, the newest format first.
        public let plans: [Data]
        public let acceptedAtMs: Int64?
        public let routes: WatchRouteIndex
        public let packHashes: [String]
    }

    /// The state after a change. A higher `revision` is a later change.
    public struct Change: Sendable {
        public let revision: Int
        public let acceptedAtMs: Int64?
        public let routes: WatchRouteIndex
        public let packHashes: [String]
    }

    /// A document with prepared runs, ready for the disk.
    public struct Plan: Sendable {
        public let json: Data
        /// The time that the server gave the document, or `nil` for version 1.
        public let serverMs: Int64?
        public let routes: [WatchRouteDocument]
        /// The route files that the runs name, and the files that must stay for another reason.
        public let routeFiles: Set<WatchRouteFile>

        public init(json: Data, serverMs: Int64?, routes: [WatchRouteDocument], routeFiles: Set<WatchRouteFile>) {
            self.json = json
            self.serverMs = serverMs
            self.routes = routes
            self.routeFiles = routeFiles
        }
    }

    public nonisolated let routeStore: WatchRouteStore
    private nonisolated let folder: URL
    private let routesFolderChanged: @Sendable (URL) -> Void
    private var order: WatchPlanOrder
    private var epoch = 0
    private var revision = 0
    /// Cached sorted hashes of valid route packs on disk, loaded once and updated on mutations.
    private var cachedPackHashes: [String]?

    /// Opens the files in `folder`. `routesFolderChanged` runs after each write of a route.
    public init(folder: URL, routesFolderChanged: @escaping @Sendable (URL) -> Void = { _ in }) {
        self.folder = folder
        self.routesFolderChanged = routesFolderChanged
        routeStore = WatchRouteStore(directory: folder.appendingPathComponent("routes", isDirectory: true))
        order = Self.readOrder(folder)
    }

    /// Reads the files at the launch, when no run records.
    public nonisolated func held() -> Held {
        Held(
            plans: [Self.planName, Self.version1Name].compactMap(readPlan),
            acceptedAtMs: Self.readOrder(folder).acceptedAtMs,
            routes: WatchRouteIndex(routeStore.routes()),
            packHashes: routeStore.packHashes()
        )
    }

    /// The JSON of the held plan, or `nil` without one.
    public func plan(epoch: Int) -> Data? {
        guard enter(epoch) else { return nil }
        return readPlan(Self.planName) ?? readPlan(Self.version1Name)
    }

    /// Starts a request to the server. Give the result to ``acceptAnswer(_:request:nowMs:epoch:)``.
    public func startRequest() -> Int { order.startRequest() }

    /// Stores the plan of an answer of the server, or returns `nil` when a newer plan is on the watch.
    public func acceptAnswer(_ plan: Plan, request: Int, nowMs: Int64, epoch: Int) -> Change? {
        guard enter(epoch), order.acceptAnswer(request: request, serverMs: plan.serverMs, nowMs: nowMs) else { return nil }
        return store(plan)
    }

    /// Stores the plan of a context of the phone, or returns `nil` when a newer plan is on the watch.
    public func acceptContext(_ plan: Plan, contextMs: Int64, epoch: Int) -> Change? {
        guard enter(epoch), order.acceptContext(contextMs: contextMs, serverMs: plan.serverMs) else { return nil }
        return store(plan)
    }

    /// Stores the route file at `url` with its `metadata`, and removes that file in each case.
    ///
    /// Returns `nil` for a file that is too large, that is not the route of the metadata, or that is not usable.
    public func receiveRoute(at url: URL, metadata: Data, epoch: Int) -> Change? {
        defer { try? FileManager.default.removeItem(at: url) }
        guard enter(epoch), let file = WatchRouteFile.decode(metadata), let route = WatchRouteDocument.read(url),
              route.id == file.routeId, route.hash == file.hash, routeStore.save(route)
        else { return nil }
        routesFolderChanged(routeStore.directory)
        return change()
    }

    /// Stores the route pack file at `url` with its `metadata`, and removes that file in each case.
    ///
    /// Returns `nil` when the epoch is old, the metadata is not a route pack, or the file is oversized or invalid.
    public func receiveRoutePack(at url: URL, metadata: Data, epoch: Int) -> Change? {
        defer { try? FileManager.default.removeItem(at: url) }
        guard enter(epoch),
              let file = WatchRoutePackFile.decode(metadata),
              let size = try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber,
              size.intValue <= RoutePack.maximumBytes,
              let data = try? Data(contentsOf: url),
              routeStore.savePack(data, hash: file.hash)
        else { return nil }
        var hashes = Set(currentPackHashes())
        hashes.insert(file.hash)
        cachedPackHashes = hashes.sorted()
        routesFolderChanged(routeStore.directory)
        return change()
    }

    /// Removes the prepared runs and the routes, and refuses each later call with an epoch before `epoch`.
    public func clear(epoch: Int) {
        _ = enter(epoch)
    }

    private func enter(_ next: Int) -> Bool {
        guard next >= epoch else { return false }
        guard next > epoch else { return true }
        epoch = next
        order.reset()
        for name in [Self.planName, Self.version1Name, Self.orderName] {
            try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
        }
        routeStore.removeAll()
        cachedPackHashes = []
        return true
    }

    /// The writes are atomic, so a crash leaves the old file.
    private func store(_ plan: Plan) -> Change {
        for route in plan.routes { routeStore.save(route) }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        if (try? plan.json.write(to: folder.appendingPathComponent(Self.planName), options: .atomic)) != nil {
            try? FileManager.default.removeItem(at: folder.appendingPathComponent(Self.version1Name))
            try? JSONEncoder().encode(order).write(to: folder.appendingPathComponent(Self.orderName), options: .atomic)
        }
        routeStore.prune(keeping: plan.routeFiles)
        if let existing = cachedPackHashes {
            let kept = Set(plan.routeFiles.map(\.hash))
            cachedPackHashes = existing.filter { kept.contains($0) }
        }
        if !plan.routes.isEmpty { routesFolderChanged(routeStore.directory) }
        return change()
    }

    private func currentPackHashes() -> [String] {
        if let cachedPackHashes { return cachedPackHashes }
        let loaded = routeStore.packHashes()
        cachedPackHashes = loaded
        return loaded
    }

    private func change() -> Change {
        revision += 1
        return Change(
            revision: revision,
            acceptedAtMs: order.acceptedAtMs,
            routes: WatchRouteIndex(routeStore.routes()),
            packHashes: currentPackHashes()
        )
    }

    private nonisolated func readPlan(_ name: String) -> Data? {
        let url = folder.appendingPathComponent(name)
        guard let size = try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber,
              size.intValue <= Self.maximumPlanBytes
        else { return nil }
        return try? Data(contentsOf: url)
    }

    private static func readOrder(_ folder: URL) -> WatchPlanOrder {
        guard let data = try? Data(contentsOf: folder.appendingPathComponent(orderName)) else { return WatchPlanOrder() }
        return (try? JSONDecoder().decode(WatchPlanOrder.self, from: data)) ?? WatchPlanOrder()
    }
}
