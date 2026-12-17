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
        /// Canvas, `#F5F2EB`. The warm ground of the phone screens.
        static let canvas = Color(hex: DesignTokens.Palette.canvas)
        /// Surface, `#FFFFFF`. The raised cards on the canvas.
        static let surface = Color(hex: DesignTokens.Palette.surface)
        /// Deep olive, `#37422A`. Work blocks and strong olive text.
        static let deepOlive = Color(hex: DesignTokens.Palette.deepOlive)
        /// Deep heather, `#7D4470`. Heart rate lines and power over the target.
        static let deepHeather = Color(hex: DesignTokens.Palette.deepHeather)
        /// Wheat, `#D4A857`. Warm-up blocks.
        static let wheat = Color(hex: DesignTokens.Palette.wheat)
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
        /// The hairline between rows and around cards, `#1F2421`.
        static let hairline = Color(hex: 0x1F2421)
        /// The Action Button orange, `#F0641E`. Only for the instant start and the marker cue.
        static let action = Color(hex: 0xF0641E)
        /// Deep heather, `#7D4470`. The ground of the hold-to-discard button.
        static let discard = Color(hex: DesignTokens.Palette.deepHeather)
        /// The minimum height of a watch touch target, also for buttons side by side.
        static let touchTarget: CGFloat = 48
        /// The minimum height of a full-width primary button and of a settings row.
        static let primaryTarget: CGFloat = 56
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

        /// The secondary numbers on the watch: bold system sans with tabular figures.
        static func watchNumber(size: CGFloat) -> SwiftUI.Font {
            .system(size: size, weight: .bold, design: .default).monospacedDigit()
        }

        /// The one main number of a watch screen: heavy system sans with tabular figures.
        ///
        /// Tabular figures keep each digit at one width, so the number does not move when it changes.
        static func watchHero(size: CGFloat) -> SwiftUI.Font {
            .system(size: size, weight: .heavy, design: .default).monospacedDigit()
        }

        /// The uppercase micro labels on the watch, such as `LAP PACE` or `REP 4 / 5`.
        static func watchMicro(size: CGFloat) -> SwiftUI.Font {
            .system(size: size, weight: .semibold, design: .monospaced)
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
