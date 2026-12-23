import SwiftUI

/// One choice of a row of choices. The chosen one has a check mark and a filled ground, so it shows without its colour.
struct ChoiceChip: View {
    let title: String
    let isSelected: Bool
    let action: () -> Void

    var body: some View {
        let label = HStack(spacing: 6) {
            if isSelected { Image(systemName: "checkmark").accessibilityHidden(true) }
            Text(title)
        }
        .scaledFont(14, weight: .semibold)
        .frame(minHeight: 30)
        if isSelected {
            Button(action: action) { label.foregroundStyle(Tokens.Colour.canvas) }
                .buttonStyle(.glassProminent)
                .tint(Tokens.Colour.deepOlive)
                .accessibilityAddTraits(.isSelected)
        } else {
            Button(action: action) { label }.buttonStyle(.glass).tint(Tokens.Colour.ink)
        }
    }
}
