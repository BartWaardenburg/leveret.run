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
}
