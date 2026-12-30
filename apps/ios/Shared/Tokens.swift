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
    /// On iPhone the ground, surface, text and accent tokens follow the appearance. Light mode has white cards on
    /// sand. Dark mode has a warm black ground, matte cards and light warm text. The values come from the Runs list
    /// boards of the Paper file. The watch always uses the light values of these tokens next to its own `Watch` palette.
    enum Colour {
        /// Sand, `#F7EFE2`. The ground of a drawn map. Dark: `#100F0D`.
        static let sand = Tokens.tone(DesignTokens.Palette.sand, dark: 0x100F0D)
        /// Paper, `#FCF7EE`. The surface of cards and sheets. Dark: `#26231F`.
        static let paper = Tokens.tone(DesignTokens.Palette.paper, dark: 0x26231F)
        /// Ink, `#1F1D1A`. The main text colour. Dark: `#F3ECDF`.
        static let ink = Tokens.tone(DesignTokens.Palette.ink, dark: 0xF3ECDF)
        /// Olive, `#56633F`. Pace bars, the first two load pips and the main accent. Dark: `#B6D47A`.
        static let olive = Tokens.tone(DesignTokens.Palette.olive, dark: 0xB6D47A)
        /// The heart rate bars of a run signature, `#A67C9B`, with a contrast of 3.5 to 1 on white. Dark: heather, `#C9A9C0`.
        static let heartRateBar = Tokens.tone(0xA67C9B, dark: DesignTokens.Palette.heather)
        /// Heather, `#C9A9C0`. Cool-down blocks and pale fills.
        static let heather = Color(hex: DesignTokens.Palette.heather)
        /// Muted, `#6A6155`. Secondary text, also on sand, where `label` has too little contrast. Dark: `#B8AE9D`.
        static let muted = Tokens.tone(DesignTokens.Palette.muted, dark: 0xB8AE9D)
        /// Line, `#E3D6C1`. Rules on the canvas. Dark: `#2F2B26`.
        static let line = Tokens.tone(DesignTokens.Palette.line, dark: 0x2F2B26)
        /// Hairline, `#F0ECE5`. The rule between two rows of a card. Dark: `#2A2622`.
        static let hairline = Tokens.tone(DesignTokens.Palette.hairline, dark: 0x2A2622)
        /// The line between the bars of a run signature, `#ECE8E0`. Dark: `#2F2B26`.
        static let signatureAxis = Tokens.tone(DesignTokens.Palette.border, dark: 0x2F2B26)
        /// Field edge, `#8E8578`. The edge of a text field, with a contrast of 3 to 1. Dark: `#7A7165`.
        static let fieldEdge = Tokens.tone(0x8E8578, dark: 0x7A7165)
        /// Ochre, `#B08A3E`. Accents and the load pips of level 3. Dark: `#E9B45C`.
        static let ochre = Tokens.tone(DesignTokens.Palette.ochre, dark: 0xE9B45C)
        /// Canvas, `#F7EFE2`. The sand ground of the phone screens. Dark: `#100F0D`.
        static let canvas = Tokens.tone(DesignTokens.Palette.sand, dark: 0x100F0D)
        /// Surface, `#FFFFFF`. The raised cards on the canvas. Dark: `#1B1916`.
        static let surface = Tokens.tone(DesignTokens.Palette.surface, dark: 0x1B1916)
        /// Deep olive, `#37422A`. Work blocks and strong olive text. Dark: `#C3CF9F`.
        static let deepOlive = Tokens.tone(DesignTokens.Palette.deepOlive, dark: 0xC3CF9F)
        /// The fill of the selected `All` chip: deep olive, `#37422A`. Dark: sage, `#B6D47A`.
        static let selection = Tokens.tone(DesignTokens.Palette.deepOlive, dark: 0xB6D47A)
        /// The text on `selection`: paper, `#FCF7EE`. Dark: `#14130F`.
        static let selectionText = Tokens.tone(DesignTokens.Palette.paper, dark: 0x14130F)
        /// Deep heather, `#7D4470`. Heart rate lines, power over the target and the load pips of level 4. Dark: `#E3A6CF`.
        static let deepHeather = Tokens.tone(DesignTokens.Palette.deepHeather, dark: 0xE3A6CF)
        /// A load pip that is off, `#E3DED4`. Dark: `#4A443B`.
        static let pipOff = Tokens.tone(0xE3DED4, dark: 0x4A443B)
        /// Wheat, `#D4A857`. Warm-up blocks.
        static let wheat = Color(hex: DesignTokens.Palette.wheat)
        /// The bar of a period that is not over yet, such as the current week. Light: line, `#E3D6C1`.
        /// Dark: `#7A7165`, with a contrast of 3.7 to 1 on the dark surface `#1B1916`.
        static let currentBar = Tokens.tone(DesignTokens.Palette.line, dark: DesignTokens.Palette.label)
        /// The shadow of a card: ink in light mode, none in dark mode, so dark cards stay matte.
        static let cardShadow = Tokens.tone(0x2E2A24, dark: 0x000000, darkOpacity: 0)
        /// The edge of a card: ink at 7%. Dark: `#F3ECDF` at 8%.
        static let cardEdge = Tokens.tone(DesignTokens.Palette.ink, opacity: 0.07, dark: 0xF3ECDF, darkOpacity: 0.08)
        /// The edge of a filter chip: ink at 12%. Dark: `#F3ECDF` at 16%.
        static let chipEdge = Tokens.tone(DesignTokens.Palette.ink, opacity: 0.12, dark: 0xF3ECDF, darkOpacity: 0.16)
    }

    /// The solid fill of each run family, with the text colour on it.
    enum Family {
        static let easy = Tokens.tone(DesignTokens.FamilyField.easy, dark: 0xB6D47A)
        static let reps = Tokens.tone(DesignTokens.FamilyField.reps, dark: 0xE3A6CF)
        static let long = Tokens.tone(DesignTokens.FamilyField.long, dark: 0x8FAE5A)
        static let steadyHard = Tokens.tone(DesignTokens.FamilyField.steadyHard, dark: 0xE9B45C)
        static let test = Tokens.tone(DesignTokens.FamilyField.test, dark: 0xF3ECDF)
        /// Paper, `#FCF7EE`, on every family fill. Dark: `#14130F`.
        static let text = Tokens.tone(DesignTokens.Palette.paper, dark: 0x14130F)
    }

    /// The fill and the text of the result pills in the runs list.
    enum Pill {
        static let bestFill = Tokens.tone(0xF4E8D3, dark: 0x3C3221)
        static let bestText = Tokens.tone(0x6B511F, dark: 0xE9B45C)
        static let cpFill = Tokens.tone(0xEDE2EA, dark: 0x3B3034)
        static let cpText = Tokens.tone(DesignTokens.Palette.deepHeather, dark: 0xE3A6CF)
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
    static func tone(_ light: UInt32, opacity: Double = 1, dark: UInt32, darkOpacity: Double = 1) -> Color {
        #if os(iOS)
        Color(uiColor: UIColor { traits in
            traits.userInterfaceStyle == .dark ? UIColor(hex: dark, alpha: darkOpacity) : UIColor(hex: light, alpha: opacity)
        })
        #else
        Color(hex: light).opacity(opacity)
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
