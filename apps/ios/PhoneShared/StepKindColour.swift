import LeveretCore
import SwiftUI

extension PreparedStepKind {
    /// The block colour of the step kind. In dark mode a work block lightens to a mid olive, so it stands out from the charcoal card.
    var colour: Color {
        switch self {
        case .warmUp: Color(hex: DesignTokens.StepKind.warmUp)
        case .work: Tokens.tone(DesignTokens.StepKind.work, dark: 0x8C9C68)
        case .recovery: Color(hex: DesignTokens.StepKind.recovery)
        case .coolDown: Color(hex: DesignTokens.StepKind.coolDown)
        }
    }

    /// The opacity of the block in a strip of one colour: work 1, warm-up and cool-down 0.7, recovery 0.4.
    var monochromeOpacity: Double {
        switch self {
        case .work: 1
        case .warmUp, .coolDown: 0.7
        case .recovery: 0.4
        }
    }
}
