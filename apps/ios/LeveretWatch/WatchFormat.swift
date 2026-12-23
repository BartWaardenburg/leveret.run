import Foundation
import LeveretCore

/// The number formats of the watch screens.
enum WatchFormat {
    /// An elapsed time, rounded down to the second, such as `4:05` or `1:24:42`.
    static func clock(_ seconds: Double) -> String {
        format(max(WatchNumber.whole(seconds.rounded(.down)) ?? 0, 0))
    }

    /// A time that counts down, rounded up to the second, so the step never shows `0:00` before it ends.
    static func countdown(_ seconds: Double) -> String {
        format(max(WatchNumber.whole(seconds.rounded(.up)) ?? 0, 0))
    }

    /// A time difference with its sign, such as `-0:18` or `+1:05`.
    static func signedClock(_ seconds: Double) -> String {
        let rounded = WatchNumber.whole(seconds) ?? 0
        return (rounded < 0 ? "\u{2212}" : "+") + format(abs(rounded))
    }

    /// A pace in minutes and seconds per kilometer, or `--:--` without a pace.
    static func pace(_ secondsPerKilometer: Double?) -> String {
        guard let secondsPerKilometer, secondsPerKilometer > 0, secondsPerKilometer < 3600,
              let seconds = WatchNumber.whole(secondsPerKilometer)
        else { return "--:--" }
        return format(seconds)
    }

    /// The pace of a speed in meters per second, or `--:--` without a useful speed.
    static func pace(speed: Double?) -> String {
        guard let speed, speed > 0.5 else { return "--:--" }
        return pace(1000 / speed)
    }

    /// A distance in kilometers with `decimals` decimals.
    static func kilometers(_ meters: Double, decimals: Int = 2) -> String {
        String(format: "%.\(decimals)f", max(meters, 0) / 1000)
    }

    /// A whole number, or `--` without a value.
    static func whole(_ value: Double?) -> String {
        WatchNumber.text(value)
    }

    private static func format(_ total: Int) -> String {
        let hours = total / 3600
        let minutes = total % 3600 / 60
        let rest = total % 60
        return hours > 0
            ? String(format: "%d:%02d:%02d", hours, minutes, rest)
            : String(format: "%d:%02d", minutes, rest)
    }
}
