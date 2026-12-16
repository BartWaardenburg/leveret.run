import LeveretCore
import SwiftUI

/// Design tokens from `DESIGN.md` (the Reed Rhythm style).
///
/// This file is hand-written for now. A token generator will replace it later.
enum Tokens {
    /// Colour tokens.
    enum Colour {
        /// Sand, `#F7EFE2`. The page background.
        static let sand = Color(hex: 0xF7EFE2)
        /// Paper, `#FCF7EE`. The surface of cards and sheets.
        static let paper = Color(hex: 0xFCF7EE)
        /// Ink, `#2E2A24`. The main text colour.
        static let ink = Color(hex: 0x2E2A24)
        /// Olive, `#56633F`. Pace bars and the main accent.
        static let olive = Color(hex: 0x56633F)
        /// Heather, `#C9A9C0`. Heart rate bars.
        static let heather = Color(hex: 0xC9A9C0)
        /// Muted, `#6A6155`. Secondary text on a light ground.
        static let muted = Color(hex: 0x6A6155)
        /// Line, `#E3D6C1`. Rules and secondary text on the black watch ground.
        static let line = Color(hex: 0xE3D6C1)
        /// Ochre, `#B08A3E`. Accents on a light ground.
        static let ochre = Color(hex: 0xB08A3E)
    }

    /// The luminous watch colours on the black ground, from `DesignTokens.Watch`.
    enum Watch {
        /// Black. The ground of every watch screen.
        static let ground = Color(hex: DesignTokens.Watch.ground)
        /// Bright sage. Power in the target and the primary action.
        static let inTarget = Color(hex: DesignTokens.Watch.inTarget)
        /// Bright pink heather. Power over the target.
        static let over = Color(hex: DesignTokens.Watch.over)
        /// Warm amber. Power under the target.
        static let under = Color(hex: DesignTokens.Watch.under)
        /// Warm off-white. Labels and secondary numbers.
        static let label = Color(hex: DesignTokens.Watch.label)
        /// The ground of a list row or a secondary button.
        static let raised = Color(white: 0.14)
    }

    /// Font tokens.
    ///
    /// The font files are not in the bundle yet, so each token uses a system font of the same kind.
    enum Font {
        /// Names and large numbers. The target family is Source Serif 4.
        static func display(size: CGFloat) -> SwiftUI.Font {
            .system(size: size, weight: .semibold, design: .serif).monospacedDigit()
        }

        /// Interface text. The target family is Figtree.
        static func interface(size: CGFloat) -> SwiftUI.Font {
            .system(size: size, weight: .regular, design: .default).monospacedDigit()
        }

        /// Large numbers on the watch. The target family is Figtree with tabular figures.
        static func watchNumber(size: CGFloat) -> SwiftUI.Font {
            .system(size: size, weight: .semibold, design: .default).monospacedDigit()
        }

        /// The one main number of a run step on the watch. The target family is Source Serif 4 bold.
        static func watchHero(size: CGFloat) -> SwiftUI.Font {
            .system(size: size, weight: .bold, design: .serif).monospacedDigit()
        }
    }
}

extension Color {
    /// Creates an opaque sRGB colour from a `0xRRGGBB` value.
    init(hex: UInt32) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255,
            opacity: 1
        )
    }
}
