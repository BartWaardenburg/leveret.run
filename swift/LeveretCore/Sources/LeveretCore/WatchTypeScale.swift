import Foundation

/// The kind of text on a watch screen. The kind sets how far the text follows the text size of the watch.
public enum WatchTextRole: CaseIterable, Hashable, Sendable {
    /// The one main number of a live screen, such as the power or the finish estimate.
    case hero
    /// The other numbers and labels of a live screen. They keep their place, so they grow only a little.
    case live
    /// The text of lists, settings, summaries, alerts and buttons. It follows the text size in full.
    case content

    /// The largest factor over the base size.
    public var maximumScale: Double {
        switch self {
        case .hero: return 1.12
        case .live: return 1.25
        case .content: return 2.2
        }
    }

    /// The smallest factor under the base size.
    public var minimumScale: Double {
        switch self {
        case .hero, .live: return 0.9
        case .content: return 0.8
        }
    }

    /// `true` when the size also follows the width of the screen, so a live screen fits on every case size.
    public var followsScreenWidth: Bool { self != .content }
}

/// The size rules of watch text: the Dynamic Type clamp per role and the fit to the screen width.
public enum WatchTypeScale {
    /// The width in points of the screen that the Paper boards use: Apple Watch Ultra 49 mm, 410 by 502 pixels.
    public static let referenceWidth = 205.0

    /// The smallest width factor. The 40 mm case is 162 points wide, so its factor is about 0.79.
    public static let minimumWidthFactor = 0.78

    /// The step of the default text size on the watch, `large`, in the order of the Dynamic Type sizes.
    public static let defaultStep = 3

    /// The text size step from which two comparison columns stack: `xxxLarge`.
    public static let twoColumnStackStep = 6

    /// The text size step from which three or more comparison columns stack: `xxLarge`.
    public static let manyColumnStackStep = 5

    /// The sizes of the main number of the live screen and the time or distance left next to it, the largest pair first.
    ///
    /// The live screen takes the first pair that fits its width, so no digit drops. The number at the side gets
    /// smaller first, and the main number stays the larger one. The last pair fits the longest numbers on each
    /// case at each text size.
    public static let mainRowSizes: [(main: Double, side: Double)] = [
        (62, 26), (56, 26), (50, 26), (50, 22), (46, 22), (42, 20), (38, 18), (34, 16), (30, 16), (26, 14),
    ]

    /// The sizes of the finish time of a race and the gap to the goal next to it, the largest pair first.
    ///
    /// The finish time is the largest number of the screen, so its smallest size stays over ``raceCellSize``.
    public static let raceRowSizes: [(main: Double, side: Double)] = [
        (40, 19), (36, 19), (33, 18), (30, 16), (28, 14), (28, 11),
    ]

    /// The size of the lap pace and the last kilometer or mile on the live screen of a race.
    public static let raceCellSize = 22.0

    /// The size of `base` for the `scaled` size that Dynamic Type gives, kept in the range of `role`.
    public static func clamp(scaled: Double, base: Double, role: WatchTextRole) -> Double {
        guard base > 0, scaled.isFinite else { return max(base, 0) }
        return min(max(scaled, base * role.minimumScale), base * role.maximumScale)
    }

    /// The factor for a screen of `width` points: 1 on the reference screen and wider, smaller on a smaller case.
    public static func widthFactor(screenWidth width: Double) -> Double {
        guard width.isFinite, width > 0 else { return 1 }
        return min(max(width / referenceWidth, minimumWidthFactor), 1)
    }

    /// The final point size of a text with `base` size, for the `scaled` Dynamic Type size and the screen width.
    ///
    /// A live screen can lower the largest factor with `limit`, from ``liveLimits``. Content ignores it.
    public static func pointSize(
        base: Double, scaled: Double, role: WatchTextRole, screenWidth: Double, limit: Double = liveLimits[0]
    ) -> Double {
        let clamped = clamp(scaled: scaled, base: base, role: role)
        guard role.followsScreenWidth else { return clamped }
        return min(clamped, max(base, 0) * limit) * widthFactor(screenWidth: screenWidth)
    }

    /// The limits for the growth of the text on a live screen, the largest first. The screen takes the first one
    /// that fits its height, so a large text size never pushes the last row off the screen.
    public static let liveLimits = [1.25, 1.12, 1.0, 0.9]

    /// `true` when `columnCount` columns of compared values stack at the text size `step`.
    ///
    /// The steps follow the order of the Dynamic Type sizes, from 0 for `xSmall` to 11 for `accessibility5`.
    /// A single column never stacks.
    public static func stacksColumns(textSizeStep step: Int, columnCount: Int) -> Bool {
        switch columnCount {
        case ...1: return false
        case 2: return step >= twoColumnStackStep
        default: return step >= manyColumnStackStep
        }
    }
}

/// The texts of the pairing code screen on the watch.
public enum WatchPairingText {
    /// The code in two groups of three characters, such as `7KQ 4MP`. Another length stays as it is.
    public static func grouped(_ code: String) -> String {
        let characters = Array(code.filter { !$0.isWhitespace })
        guard characters.count == 6 else { return code }
        return String(characters[0..<3]) + " " + String(characters[3..<6])
    }

    /// The time left on the code, such as `09:14 left`, or `nil` when the code expired.
    ///
    /// The time rounds up to the second, so the screen never shows `00:00 left` before the end.
    public static func timeLeft(expiresAtMs: Int64, nowMs: Int64) -> String? {
        let remaining = expiresAtMs - nowMs
        guard remaining > 0 else { return nil }
        let seconds = Int((remaining + 999) / 1000)
        return String(format: "%02d:%02d left", seconds / 60, seconds % 60)
    }
}
