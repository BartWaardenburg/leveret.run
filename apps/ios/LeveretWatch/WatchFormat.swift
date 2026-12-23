import Foundation
import LeveretCore

/// The number formats of the watch screens that do not follow the settings of the account. See `WatchDisplay` for the others.
enum WatchFormat {
    /// An elapsed time, rounded down to the second, such as `4:05` or `1:24:42`.
    static func clock(_ seconds: Double) -> String {
        format(max(WatchNumber.whole(seconds.rounded(.down)) ?? 0, 0))
    }

    /// A time that counts down, rounded up to the second, so the step never shows `0:00` before it ends.
    static func countdown(_ seconds: Double) -> String {
        format(max(WatchNumber.whole(seconds.rounded(.up)) ?? 0, 0))
    }

    /// A time difference with its sign, such as `-0:18` or `+1:05`, and `0:00` without a difference.
    static func signedClock(_ seconds: Double) -> String {
        let rounded = WatchNumber.whole(seconds) ?? 0
        let sign = rounded == 0 ? "" : (rounded < 0 ? "\u{2212}" : "+")
        return sign + format(abs(rounded))
    }

    /// A difference in seconds with its sign, such as `−3 s`, and `0 s` without a difference.
    static func signedSeconds(_ seconds: Int) -> String {
        seconds == 0 ? "0 s" : "\(seconds < 0 ? "\u{2212}" : "+")\(abs(seconds)) s"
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
