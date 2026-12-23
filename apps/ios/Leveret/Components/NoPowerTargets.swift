import LeveretCore
import SwiftUI

/// The note of a planned run without power targets, with the way to a critical power.
struct NoPowerTargets: View {
    var body: some View {
        AdaptiveRow(spacing: 12) {
            Label("No power targets without a critical power", systemImage: "bolt.slash")
                .scaledFont(14, weight: .medium)
                .foregroundStyle(Tokens.Colour.ink)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            NavigationLink { SettingsView() } label: {
                Text("Set").scaledFont(15, weight: .semibold).frame(minHeight: 30)
            }
            .buttonStyle(.glass)
            .tint(Tokens.Colour.ink)
            .accessibilityLabel("Set critical power")
        }
    }
}

extension LeveretPhoneModel {
    /// `true` for an open run that gets its power targets only after the account has a critical power.
    func lacksPowerTargets(_ run: ScheduledRun) -> Bool {
        run.status != .done && fitness != nil && currentCp == nil && run.steps.allSatisfy { $0.target == .none }
    }
}
