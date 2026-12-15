import Foundation

/// The power of a Cycling Power Measurement (Bluetooth characteristic `0x2A63`).
///
/// The characteristic starts with 16 bits of flags and a signed 16-bit power in watts, both little-endian.
/// The optional fields after the power are not read.
public struct CyclingPowerMeasurement: Hashable, Sendable {
    /// The instantaneous power in watts.
    public let watts: Int

    /// Reads a measurement. Returns `nil` when `data` is shorter than 4 bytes.
    public init?(data: Data) {
        let bytes = [UInt8](data)
        guard bytes.count >= 4 else { return nil }
        watts = Int(Int16(bitPattern: UInt16(bytes[2]) | UInt16(bytes[3]) << 8))
    }
}

/// A Running Speed and Cadence Measurement (Bluetooth characteristic `0x2A53`).
///
/// The layout is 8 bits of flags, an unsigned 16-bit speed in 1/256 meters per second, and an 8-bit cadence per minute.
/// Flag bit 0 adds a 16-bit stride length in centimeters. Flag bit 1 adds a 32-bit total distance in decimeters.
/// Flag bit 2 is set when the runner runs and clear when the runner walks.
public struct RunningSpeedCadenceMeasurement: Hashable, Sendable {
    /// The instantaneous speed in meters per second.
    public let metersPerSecond: Double
    /// The instantaneous cadence, as the sensor sends it, per minute.
    public let cadence: Int
    /// The stride length in meters, when the sensor sends it.
    public let strideLength: Double?
    /// The total distance in meters, when the sensor sends it.
    public let totalDistance: Double?
    /// `true` when the sensor reports running, `false` when it reports walking.
    public let isRunning: Bool

    /// Reads a measurement. Returns `nil` when `data` is shorter than its flags require.
    public init?(data: Data) {
        let bytes = [UInt8](data)
        guard bytes.count >= 4 else { return nil }
        let flags = bytes[0]
        let hasStride = flags & 0b001 != 0
        let hasDistance = flags & 0b010 != 0
        let needed = 4 + (hasStride ? 2 : 0) + (hasDistance ? 4 : 0)
        guard bytes.count >= needed else { return nil }

        metersPerSecond = Double(UInt16(bytes[1]) | UInt16(bytes[2]) << 8) / 256
        cadence = Int(bytes[3])
        isRunning = flags & 0b100 != 0

        var offset = 4
        if hasStride {
            strideLength = Double(UInt16(bytes[offset]) | UInt16(bytes[offset + 1]) << 8) / 100
            offset += 2
        } else {
            strideLength = nil
        }
        if hasDistance {
            let raw = UInt32(bytes[offset])
                | UInt32(bytes[offset + 1]) << 8
                | UInt32(bytes[offset + 2]) << 16
                | UInt32(bytes[offset + 3]) << 24
            totalDistance = Double(raw) / 10
        } else {
            totalDistance = nil
        }
    }
}

/// One speed and cadence reading from a sensor.
public struct StrideSample: Hashable, Sendable {
    /// The time of the reading.
    public let timestamp: Date
    /// The speed in meters per second.
    public let metersPerSecond: Double
    /// The cadence per minute, as the sensor sends it.
    public let cadence: Int

    /// Creates a stride sample.
    public init(timestamp: Date, metersPerSecond: Double, cadence: Int) {
        self.timestamp = timestamp
        self.metersPerSecond = metersPerSecond
        self.cadence = cadence
    }
}
