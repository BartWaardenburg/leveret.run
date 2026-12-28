import Foundation

/// A 256 m spatial grid index built once at route pack load, grouped by level of detail.
public struct RoutePackIndex: Hashable, Sendable {
    /// The edge length of one spatial grid cell, in meters.
    public static let cellSizeM: Double = 256
    /// The maximum number of points returned for one frame.
    public static let maxFramePoints = 6_000
    /// Features spanning more than this many cells stay in the overflow list to avoid large grid insertions.
    private static let maxCellsPerFeature = 4_096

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
    }

    private let entries: [Entry]
    private let grids: [UInt8: Grid]

    /// Builds a spatial grid per `lod` from the pre-projected `features`.
    public init(features: [RoutePack.Feature]) {
        var entries: [Entry] = []
        entries.reserveCapacity(features.count)
        var grids: [UInt8: Grid] = [:]

        for (index, feature) in features.enumerated() {
            entries.append(Entry(kind: feature.kind, bounds: feature.bounds, pointCount: feature.pointCount))
            let minX = Self.cellCoord(feature.bounds.minX)
            let maxX = Self.cellCoord(feature.bounds.maxX)
            let minY = Self.cellCoord(feature.bounds.minY)
            let maxY = Self.cellCoord(feature.bounds.maxY)
            let spanX = maxX - minX + 1
            let spanY = maxY - minY + 1

            var grid = grids[feature.lod] ?? Grid()
            if spanX > 0, spanY > 0, spanX <= Self.maxCellsPerFeature, spanY <= Self.maxCellsPerFeature,
               spanX * spanY <= Self.maxCellsPerFeature
            {
                for x in minX...maxX {
                    for y in minY...maxY {
                        grid.cells[CellKey(x: x, y: y), default: []].append(index)
                    }
                }
            } else {
                grid.overflow.append(index)
            }
            grids[feature.lod] = grid
        }

        self.entries = entries
        self.grids = grids
    }

    /// Returns the indices of features at `lod` whose bounds intersect `window`, grouped by class and capped at `maxPoints`.
    ///
    /// When the visible set exceeds `maxPoints`, minor roads are dropped first, then paths.
    /// If the remaining classes still exceed `maxPoints`, lower-priority features are trimmed until the total fits.
    public func features(
        in window: RouteMapWindow, lod: UInt8 = RoutePack.detailLOD, maxPoints: Int = RoutePackIndex.maxFramePoints
    ) -> [RoutePackClass: [Int]] {
        guard window.radiusM >= 0, window.center.x.isFinite, window.center.y.isFinite, window.radiusM.isFinite,
              maxPoints > 0, let grid = grids[lod]
        else { return [:] }

        let bounds = window.bounds
        let minX = Self.cellCoord(bounds.minX)
        let maxX = Self.cellCoord(bounds.maxX)
        let minY = Self.cellCoord(bounds.minY)
        let maxY = Self.cellCoord(bounds.maxY)

        var seen = Set<Int>()
        var matched: [Int] = []

        func consider(_ index: Int) {
            guard seen.insert(index).inserted else { return }
            if entries[index].bounds.intersects(center: window.center, radiusM: window.radiusM) {
                matched.append(index)
            }
        }

        for index in grid.overflow {
            consider(index)
        }

        if minX <= maxX, minY <= maxY {
            for x in minX...maxX {
                for y in minY...maxY {
                    guard let bucket = grid.cells[CellKey(x: x, y: y)] else { continue }
                    for index in bucket {
                        consider(index)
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

    private static func cellCoord(_ meters: Double) -> Int {
        Int(floor(meters / cellSizeM))
    }
}
