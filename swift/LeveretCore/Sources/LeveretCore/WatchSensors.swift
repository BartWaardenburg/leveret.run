import Foundation

/// The last readings of the sensors of the watch. The live screen, the recording and the auto-pause read them here.
///
/// A sensor that stops gives no value after ``SensorReading/watchLimit``. The recording then has a gap, and not the
/// last number again and again. The averages, the load and the auto-pause leave out a second without a value.
public struct WatchSensors: Sendable {
    /// The heart rate in beats per minute.
    public var heartRate = SensorReading(limit: SensorReading.watchLimit)
    /// The power that the watch measures, in watts.
    public var power = SensorReading(limit: SensorReading.watchLimit)
    /// The speed that the watch measures, in meters per second.
    public var speed = SensorReading(limit: SensorReading.watchLimit)

    public init() {}
}
