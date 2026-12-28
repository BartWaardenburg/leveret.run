import Foundation

/// A 256 m spatial grid index built once at route pack load, grouped by level of detail.
public struct RoutePackIndex: Hashable, Sendable {
    /// The edge length of one spatial grid cell, in meters.
    public static let cellSizeM: Double = 256
    /// The maximum number of points returned for one frame.
    public static let maxFramePoints = 6_000
    /// Features spanning more than this many cells stay in the overflow list to avoid large grid insertions.
    private static let maxCellsPerFeature = 1_024
    /// Cap on total cell insertions across one pack so pathological bounding boxes cannot stall load.
    private static let maxTotalCellInsertions = 65_536
    private static let maxCellCoordDouble: Double = 1_000_000_000

    private struct CellKey: Hashable, Sendable {
        let x: Int
        let y: Int
    }

    private struct Entry: Hashable, Sendable {
        let kind: RoutePackClass
        let bounds: RouteBounds
        let pointCount: Int
    }

    private struct Grid: Hashable, Sendable {
        var cells: [CellKey: [Int]] = [:]
        var overflow: [Int] = []
        var minCellX = Int.max
        var maxCellX = Int.min
        var minCellY = Int.max
        var maxCellY = Int.min

        var hasCells: Bool { minCellX <= maxCellX && minCellY <= maxCellY }

        mutating func insert(_ index: Int, bounds: RouteBounds, remainingBudget: inout Int) {
            guard let minX = RoutePackIndex.safeCellCoord(bounds.minX),
                  let maxX = RoutePackIndex.safeCellCoord(bounds.maxX),
                  let minY = RoutePackIndex.safeCellCoord(bounds.minY),
                  let maxY = RoutePackIndex.safeCellCoord(bounds.maxY),
                  minX <= maxX, minY <= maxY
            else {
                overflow.append(index)
                return
            }

            let spanX = maxX - minX + 1
            let spanY = maxY - minY + 1
            let (cellCount, mulOverflow) = spanX.multipliedReportingOverflow(by: spanY)
            guard !mulOverflow,
                  cellCount <= RoutePackIndex.maxCellsPerFeature,
                  cellCount <= remainingBudget
            else {
                overflow.append(index)
                return
            }

            remainingBudget -= cellCount
            if minX < minCellX { minCellX = minX }
            if maxX > maxCellX { maxCellX = maxX }
            if minY < minCellY { minCellY = minY }
            if maxY > maxCellY { maxCellY = maxY }

            for x in minX...maxX {
                for y in minY...maxY {
                    cells[CellKey(x: x, y: y), default: []].append(index)
                }
            }
        }
    }

    private let entries: [Entry]
    private let grids: [UInt8: Grid]

    /// Builds a spatial grid per `lod` from the pre-projected `features`.
    public init(features: [RoutePack.Feature]) {
        var entries: [Entry] = []
        entries.reserveCapacity(features.count)
        var grids: [UInt8: Grid] = [:]
        var remainingBudget = Self.maxTotalCellInsertions

        for (index, feature) in features.enumerated() {
            entries.append(Entry(kind: feature.kind, bounds: feature.bounds, pointCount: feature.pointCount))
            // Mutate the grid in place to avoid copy-on-write dictionary copies on each feature.
            grids[feature.lod, default: Grid()].insert(index, bounds: feature.bounds, remainingBudget: &remainingBudget)
        }

        self.entries = entries
        self.grids = grids
    }

    /// Returns the indices of features at `lod` whose class is in `visibleClasses` and whose bounds intersect `window`,
    /// grouped by class and capped at `maxPoints`.
    ///
    /// Hidden classes are excluded before counting points toward `maxPoints`.
    /// When the visible set exceeds `maxPoints`, minor roads are dropped first, then paths.
    /// If the remaining classes still exceed `maxPoints`, lower-priority features are trimmed until the total fits.
    public func features(
        in window: RouteMapWindow,
        lod: UInt8 = RoutePack.detailLOD,
        visibleClasses: Set<RoutePackClass> = Set(RoutePackClass.allCases),
        maxPoints: Int = RoutePackIndex.maxFramePoints
    ) -> [RoutePackClass: [Int]] {
        guard !visibleClasses.isEmpty,
              window.radiusM >= 0,
              window.center.x.isFinite,
              window.center.y.isFinite,
              window.radiusM.isFinite,
              maxPoints > 0,
              let grid = grids[lod]
        else { return [:] }

        var seen = Set<Int>()
        var matched: [Int] = []

        func consider(_ index: Int) {
            let entry = entries[index]
            guard visibleClasses.contains(entry.kind),
                  seen.insert(index).inserted,
                  entry.bounds.intersects(center: window.center, radiusM: window.radiusM)
            else { return }
            matched.append(index)
        }

        for index in grid.overflow {
            consider(index)
        }

        if grid.hasCells {
            // Clamp the query window against the occupied cell range in Double before converting to Int
            // so distant off-route windows skip empty space and huge finite radii never trap.
            let rawMinX = floor((window.center.x - window.radiusM) / Self.cellSizeM)
            let rawMaxX = floor((window.center.x + window.radiusM) / Self.cellSizeM)
            let rawMinY = floor((window.center.y - window.radiusM) / Self.cellSizeM)
            let rawMaxY = floor((window.center.y + window.radiusM) / Self.cellSizeM)

            let clampedMinX = max(rawMinX, Double(grid.minCellX))
            let clampedMaxX = min(rawMaxX, Double(grid.maxCellX))
            let clampedMinY = max(rawMinY, Double(grid.minCellY))
            let clampedMaxY = min(rawMaxY, Double(grid.maxCellY))

            if clampedMinX <= clampedMaxX, clampedMinY <= clampedMaxY {
                let minX = Int(clampedMinX)
                let maxX = Int(clampedMaxX)
                let minY = Int(clampedMinY)
                let maxY = Int(clampedMaxY)

                let (rectCells, overflow) = (maxX - minX + 1).multipliedReportingOverflow(by: maxY - minY + 1)
                if overflow || rectCells > grid.cells.count {
                    for (key, bucket) in grid.cells where key.x >= minX && key.x <= maxX && key.y >= minY && key.y <= maxY {
                        for index in bucket {
                            consider(index)
                        }
                    }
                } else {
                    for x in minX...maxX {
                        for y in minY...maxY {
                            guard let bucket = grid.cells[CellKey(x: x, y: y)] else { continue }
                            for index in bucket {
                                consider(index)
                            }
                        }
                    }
                }
            }
        }

        guard !matched.isEmpty else { return [:] }
        matched.sort()

        var grouped: [RoutePackClass: [Int]] = [:]
        var classPoints: [RoutePackClass: Int] = [:]
        var totalPoints = 0

        for index in matched {
            let entry = entries[index]
            grouped[entry.kind, default: []].append(index)
            classPoints[entry.kind, default: 0] += entry.pointCount
            totalPoints += entry.pointCount
        }

        if totalPoints > maxPoints {
            // Drop minor roads first, then paths, to preserve orientation landmarks within the frame budget.
            for droppable in [RoutePackClass.roadMinor, RoutePackClass.path] where totalPoints > maxPoints {
                if let points = classPoints.removeValue(forKey: droppable) {
                    grouped.removeValue(forKey: droppable)
                    totalPoints -= points
                }
            }
        }

        if totalPoints > maxPoints {
            let trimOrder: [RoutePackClass] = [.open, .waterLine, .woods, .waterArea, .roadMajor]
            for kind in trimOrder where totalPoints > maxPoints {
                guard var indices = grouped[kind] else { continue }
                while totalPoints > maxPoints, let removed = indices.popLast() {
                    totalPoints -= entries[removed].pointCount
                }
                if indices.isEmpty {
                    grouped.removeValue(forKey: kind)
                } else {
                    grouped[kind] = indices
                }
            }
        }

        return grouped
    }

    private static func safeCellCoord(_ meters: Double) -> Int? {
        guard meters.isFinite else { return nil }
        let scaled = floor(meters / cellSizeM)
        guard scaled >= -maxCellCoordDouble, scaled <= maxCellCoordDouble else { return nil }
        return Int(scaled)
    }
}
