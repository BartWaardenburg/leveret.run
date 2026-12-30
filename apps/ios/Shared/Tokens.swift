import LeveretCore
import SwiftUI
#if os(iOS)
import UIKit
#endif

/// Design tokens from `DESIGN.md` (the Reed Rhythm style).
///
/// This file is hand-written for now. A token generator will replace it later.
enum Tokens {
    /// Colour tokens.
    ///
    /// On iPhone the ground, surface, text and accent tokens follow the appearance. Light mode keeps the
    /// Precision Instrument values. Dark mode uses a warm charcoal ground, matte cards and light warm text.
    /// The watch always uses the light values of these tokens next to its own `Watch` palette.
    enum Colour {
        /// Sand, `#F7EFE2`. The page background. Dark: `#1B1A17`.
        static let sand = Tokens.tone(0xF7EFE2, dark: 0x1B1A17)
        /// Paper, `#FCF7EE`. The surface of cards and sheets. Dark: `#26231F`.
        static let paper = Tokens.tone(0xFCF7EE, dark: 0x26231F)
        /// Ink, `#2E2A24`. The main text colour. Dark: `#EDE6DA`.
        static let ink = Tokens.tone(0x2E2A24, dark: 0xEDE6DA)
        /// Olive, `#56633F`. Pace bars and the main accent. Dark: `#A7B784`.
        static let olive = Tokens.tone(0x56633F, dark: 0xA7B784)
        /// Heather, `#C9A9C0`. Heart rate bars.
        static let heather = Color(hex: 0xC9A9C0)
        /// Muted, `#6A6155`. Secondary text. Dark: `#A79E90`.
        static let muted = Tokens.tone(0x6A6155, dark: 0xA79E90)
        /// Line, `#E3D6C1`. Rules and secondary text on the black watch ground. Dark: `#3A3630`.
        static let line = Tokens.tone(0xE3D6C1, dark: 0x3A3630)
        /// Ochre, `#B08A3E`. Accents. Dark: `#D2AC62`.
        static let ochre = Tokens.tone(0xB08A3E, dark: 0xD2AC62)
        /// Canvas, `#FAFAF8`. The ground of the phone screens, from the ground token. Dark: `#161513`.
        static let canvas = Tokens.tone(DesignTokens.Palette.ground, dark: 0x161513)
        /// Surface, `#FFFFFF`. The raised cards on the canvas. Dark: `#211F1C`.
        static let surface = Tokens.tone(DesignTokens.Palette.surface, dark: 0x211F1C)
        /// Deep olive, `#37422A`. Work blocks and strong olive text. Dark: `#C3CF9F`.
        static let deepOlive = Tokens.tone(DesignTokens.Palette.deepOlive, dark: 0xC3CF9F)
        /// Deep heather, `#7D4470`. Heart rate lines and power over the target. Dark: `#D7A3C9`.
        static let deepHeather = Tokens.tone(DesignTokens.Palette.deepHeather, dark: 0xD7A3C9)
        /// Wheat, `#D4A857`. Warm-up blocks.
        static let wheat = Color(hex: DesignTokens.Palette.wheat)
        /// The bar of a period that is not over yet, such as the current week. Light: line, `#E3D6C1`.
        /// Dark: `#7A7165`, with a contrast of 3.4 to 1 on the dark surface `#211F1C`.
        static let currentBar = Tokens.tone(DesignTokens.Palette.line, dark: DesignTokens.Palette.label)
        /// The shadow of a card: ink in light mode, none in dark mode, so dark cards stay matte.
        static let cardShadow = Tokens.tone(0x2E2A24, dark: 0x000000, darkOpacity: 0)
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
        /// Dark ink, `#10140B`. The text on the Action Button orange, where white has a contrast of only 3.2 to 1.
        static let actionInk = Color(hex: 0x10140B)
        /// The ground of the readiness band on the pre-run screen, `#141414`.
        static let band = Color(hex: 0x141414)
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
    /// The iPhone tokens scale with the text size that the runner sets in iOS: see `View.scaledFont(_:weight:design:)`.
    enum Font {
        /// Names and large numbers on iPhone, at the default size of an iOS text style. The target family is Source Serif 4.
        static func display(_ style: SwiftUI.Font.TextStyle) -> SwiftUI.Font {
            .system(style, design: .serif, weight: .semibold).monospacedDigit()
        }

        /// Interface text on iPhone, at the default size of an iOS text style. The target family is Figtree.
        static func interface(_ style: SwiftUI.Font.TextStyle, weight: SwiftUI.Font.Weight = .regular) -> SwiftUI.Font {
            .system(style, design: .default, weight: weight).monospacedDigit()
        }

        /// Interface text at a fixed size, for the watch spike screen. The watch fonts do not follow the iPhone text size.
        static func interface(size: CGFloat) -> SwiftUI.Font {
            .system(size: size, weight: .regular, design: .default).monospacedDigit()
        }

        /// The iOS text style that scales a design size, from `PhoneTypeScale` in `LeveretCore`.
        static func textStyle(forPointSize pointSize: CGFloat) -> SwiftUI.Font.TextStyle {
            switch PhoneTypeScale.textStyle(forPointSize: Double(pointSize)) {
            case .largeTitle: .largeTitle
            case .title: .title
            case .title2: .title2
            case .title3: .title3
            case .body: .body
            case .callout: .callout
            case .subheadline: .subheadline
            case .footnote: .footnote
            case .caption: .caption
            case .caption2: .caption2
            }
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

/// A system font at a design size that scales with the text size of iOS, with tabular figures.
///
/// The size scales with the iOS text style whose default size is nearest, so 15 pt text grows like `subheadline`.
private struct ScaledFont: ViewModifier {
    @ScaledMetric private var size: CGFloat
    private let weight: Font.Weight
    private let design: Font.Design

    init(size: CGFloat, weight: Font.Weight, design: Font.Design) {
        _size = ScaledMetric(wrappedValue: size, relativeTo: Tokens.Font.textStyle(forPointSize: size))
        self.weight = weight
        self.design = design
    }

    func body(content: Content) -> some View {
        content.font(.system(size: size, weight: weight, design: design).monospacedDigit())
    }
}

extension View {
    /// Sets an interface font of `size` points at the default text size. The font scales with the iOS text size.
    func scaledFont(_ size: CGFloat, weight: Font.Weight = .regular, design: Font.Design = .default) -> some View {
        modifier(ScaledFont(size: size, weight: weight, design: design))
    }

    /// Sets the serif display font for names and large numbers. The font scales with the iOS text size.
    func displayFont(_ size: CGFloat) -> some View {
        modifier(ScaledFont(size: size, weight: .semibold, design: .serif))
    }
}

extension Tokens {
    /// A colour that follows the appearance on iPhone and keeps the light value on the watch.
    static func tone(_ light: UInt32, dark: UInt32, darkOpacity: Double = 1) -> Color {
        #if os(iOS)
        Color(uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark ? UIColor(hex: dark, alpha: darkOpacity) : UIColor(hex: light, alpha: 1)
        })
        #else
        Color(hex: light)
        #endif
    }
}

#if os(iOS)
extension UIColor {
    /// Creates an sRGB colour from a `0xRRGGBB` value.
    convenience init(hex: UInt32, alpha: Double) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: CGFloat(alpha)
        )
    }
}
#endif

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
