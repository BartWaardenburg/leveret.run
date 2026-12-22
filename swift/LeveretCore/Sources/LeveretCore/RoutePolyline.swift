import Foundation

/// One point of a route in degrees.
public struct GeoPoint: Codable, Hashable, Sendable {
    public let lat: Double
    public let lon: Double

    public init(lat: Double, lon: Double) {
        self.lat = lat
        self.lon = lon
    }
}

/// The text form of a route line and the route edits of the phone.
///
/// The server stores a line in the encoded polyline format with 5 decimals. The phone also reads the older form with
/// `lat,lon` pairs joined with `;`, for example `52.35,4.90;52.36,4.91`.
public enum RoutePolyline {
    /// Returns the points of `text`, or an empty array when the text is not a whole line on the earth.
    public static func decode(_ text: String) -> [GeoPoint] {
        // The encoded format has no comma.
        let points = text.contains(",") ? decodePairs(text) : decodeValues(text)
        guard let points, points.allSatisfy({ (-90...90).contains($0.lat) && (-180...180).contains($0.lon) }) else { return [] }
        return points
    }

    /// Returns the encoded polyline of `points` with 5 decimals.
    public static func encode(_ points: [GeoPoint]) -> String {
        var bytes: [UInt8] = []
        var last = (lat: 0, lon: 0)
        for point in points {
            let next = (lat: Int((point.lat * 1e5).rounded()), lon: Int((point.lon * 1e5).rounded()))
            append(next.lat - last.lat, to: &bytes)
            append(next.lon - last.lon, to: &bytes)
            last = next
        }
        return String(decoding: bytes, as: UTF8.self)
    }

    private static func decodePairs(_ text: String) -> [GeoPoint]? {
        var points: [GeoPoint] = []
        for pair in text.split(separator: ";") {
            let parts = pair.split(separator: ",")
            guard parts.count == 2,
                  let lat = Double(parts[0].trimmingCharacters(in: .whitespaces)),
                  let lon = Double(parts[1].trimmingCharacters(in: .whitespaces))
            else { return nil }
            points.append(GeoPoint(lat: lat, lon: lon))
        }
        return points
    }

    private static func decodeValues(_ text: String) -> [GeoPoint]? {
        var values: [Int] = []
        var value = 0
        var shift = 0
        for byte in text.utf8 {
            // A coordinate needs at most 6 groups of 5 bits.
            guard (63...126).contains(byte), shift < 30 else { return nil }
            let group = Int(byte) - 63
            value |= (group & 0x1F) << shift
            shift += 5
            guard group < 0x20 else { continue }
            values.append(value & 1 == 1 ? ~(value >> 1) : value >> 1)
            value = 0
            shift = 0
        }
        guard shift == 0, values.count.isMultiple(of: 2) else { return nil }
        var last = (lat: 0, lon: 0)
        return stride(from: 0, to: values.count, by: 2).map { index in
            last = (last.lat + values[index], last.lon + values[index + 1])
            return GeoPoint(lat: Double(last.lat) / 1e5, lon: Double(last.lon) / 1e5)
        }
    }

    private static func append(_ value: Int, to bytes: inout [UInt8]) {
        var rest = value < 0 ? ~(value << 1) : value << 1
        while rest >= 0x20 {
            bytes.append(UInt8(0x20 | (rest & 0x1F)) + 63)
            rest >>= 5
        }
        bytes.append(UInt8(rest) + 63)
    }

    /// Returns the route in the other direction.
    public static func reversed(_ points: [GeoPoint]) -> [GeoPoint] {
        Array(points.reversed())
    }

    /// Returns the route out and back to the start. The turn point is not repeated.
    public static func outAndBack(_ points: [GeoPoint]) -> [GeoPoint] {
        guard points.count > 1 else { return points }
        return points + points.dropLast().reversed()
    }

    /// Returns the length of the line in meters, with the haversine formula.
    public static func lengthM(_ points: [GeoPoint]) -> Double {
        guard points.count > 1 else { return 0 }
        return zip(points, points.dropFirst()).reduce(0) { $0 + distanceM($1.0, $1.1) }
    }

    /// Returns the distance between two points in meters, with the haversine formula.
    public static func distanceM(_ lhs: GeoPoint, _ rhs: GeoPoint) -> Double {
        let radius = 6_371_000.0
        let lat1 = lhs.lat * .pi / 180
        let lat2 = rhs.lat * .pi / 180
        let dLat = lat2 - lat1
        let dLon = (rhs.lon - lhs.lon) * .pi / 180
        let a = sin(dLat / 2) * sin(dLat / 2) + cos(lat1) * cos(lat2) * sin(dLon / 2) * sin(dLon / 2)
        return 2 * radius * atan2(a.squareRoot(), (1 - a).squareRoot())
    }

    /// Returns a GPX 1.1 document with one track of `points`.
    public static func gpx(name: String, points: [GeoPoint]) -> String {
        let escaped = xmlEscaped(name)
        let rows = points.map {
            "      <trkpt lat=\"\(RunFormat.fixed($0.lat, digits: 6))\" lon=\"\(RunFormat.fixed($0.lon, digits: 6))\"/>"
        }
        return ([
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
            "<gpx version=\"1.1\" creator=\"Leveret\" xmlns=\"http://www.topografix.com/GPX/1/1\">",
            "  <trk>",
            "    <name>\(escaped)</name>",
            "    <trkseg>",
        ] + rows + [
            "    </trkseg>",
            "  </trk>",
            "</gpx>",
        ]).joined(separator: "\n") + "\n"
    }

    /// Returns `text` safe for XML content and attributes.
    ///
    /// The five XML special characters become entities. Control characters that XML 1.0 forbids are dropped,
    /// so a pasted route name never makes the GPX file unreadable.
    public static func xmlEscaped(_ text: String) -> String {
        var result = ""
        for scalar in text.unicodeScalars {
            switch scalar {
            case "&": result += "&amp;"
            case "<": result += "&lt;"
            case ">": result += "&gt;"
            case "\"": result += "&quot;"
            case "'": result += "&apos;"
            case "\t", "\n", "\r": result.unicodeScalars.append(scalar)
            default:
                let value = scalar.value
                let allowed = (0x20...0xD7FF).contains(value) || (0xE000...0xFFFD).contains(value) || (0x10000...0x10FFFF).contains(value)
                if allowed { result.unicodeScalars.append(scalar) }
            }
        }
        return result
    }
}

/// The widths of the blocks of a workout strip.
public enum WorkoutStripLayout {
    /// The meters per second that a distance step counts for its width.
    public static let distanceSpeedMps = 4.0
    /// The seconds that a step without an end counts for its width.
    public static let buttonSeconds = 60.0

    /// Returns the planned seconds of each step.
    public static func seconds(_ steps: [PreparedStep]) -> [Double] {
        steps.map { step in
            switch step.end {
            case let .time(seconds): max(0, seconds)
            case let .distance(meters): max(0, meters) / distanceSpeedMps
            case .button: buttonSeconds
            }
        }
    }

    /// Returns the start and the width of each block as shares of the full strip, from 0 to 1.
    public static func fractions(_ steps: [PreparedStep]) -> [(start: Double, width: Double)] {
        let widths = seconds(steps)
        let total = widths.reduce(0, +)
        guard total > 0 else { return [] }
        var start = 0.0
        return widths.map { width in
            defer { start += width }
            return (start / total, width / total)
        }
    }

    /// Returns the planned distance of `steps` in meters. A time step counts `paceSecPerKm`.
    public static func plannedMeters(_ steps: [PreparedStep], paceSecPerKm: Double) -> Double {
        guard paceSecPerKm > 0 else { return 0 }
        return steps.reduce(0) { total, step in
            switch step.end {
            case let .time(seconds): total + seconds / paceSecPerKm * 1000
            case let .distance(meters): total + meters
            case .button: total + buttonSeconds / paceSecPerKm * 1000
            }
        }
    }

    /// Returns a structure line in words, for example `15 min warm-up, 5 x 3 min, 10 min cool-down`.
    ///
    /// Repeated work and recovery pairs with the same ends fold into one `n x` group and one recovery entry.
    /// A step of 1000 m or more shows its length in `unit`.
    public static func structureLine(_ steps: [PreparedStep], unit: DistanceUnitChoice = .km) -> String {
        var parts: [String] = []
        var index = 0
        while index < steps.count {
            let step = steps[index]
            if step.kind == .work {
                var count = 1
                var cursor = index + 1
                while cursor + 1 < steps.count,
                      steps[cursor].kind == .recovery, steps[cursor].end == steps[index + 1].end, steps[cursor + 1].kind == .work,
                      steps[cursor + 1].end == step.end {
                    count += 1
                    cursor += 2
                }
                if count > 1 {
                    parts.append("\(count) x \(endText(step.end, unit))")
                    parts.append("\(endText(steps[index + 1].end, unit)) \(kindText(.recovery))")
                    // The server also gives the last rep a recovery. It belongs to the group.
                    let endsWithRecovery = cursor < steps.count && steps[cursor].kind == .recovery && steps[cursor].end == steps[index + 1].end
                    index = endsWithRecovery ? cursor + 1 : cursor
                    continue
                }
                parts.append(endText(step.end, unit))
            } else {
                parts.append("\(endText(step.end, unit)) \(kindText(step.kind))")
            }
            index += 1
        }
        return parts.joined(separator: ", ")
    }

    private static func endText(_ end: PreparedStepEnd, _ unit: DistanceUnitChoice) -> String {
        switch end {
        case let .time(seconds):
            let minutes = seconds / 60
            return minutes.rounded() == minutes ? "\(RunFormat.whole(minutes)) min" : "\(RunFormat.whole(seconds)) s"
        case let .distance(meters):
            return unit.stepLength(meters: meters)
        case .button:
            return "open"
        }
    }

    private static func kindText(_ kind: PreparedStepKind) -> String {
        switch kind {
        case .warmUp: "warm-up"
        case .work: "work"
        case .recovery: "easy"
        case .coolDown: "cool-down"
        }
    }
}
