import LeveretCore
import SwiftUI

/// The workout strip: one block for each step on a time axis.
///
/// A work block is full height, a warm-up or a cool-down is two thirds, and a recovery is under half, so the
/// rhythm of the workout reads at a glance. `progress` draws a needle at a share of the strip.
///
/// With `monochrome`, each block uses the foreground style and the step kind sets the opacity: work 1,
/// warm-up and cool-down 0.7, recovery 0.4. A widget in the accented rendering mode uses it.
struct WorkoutStrip: View {
    let steps: [PreparedStep]
    var height: CGFloat = 28
    var progress: Double?
    var monochrome = false

    var body: some View {
        Canvas { context, size in
            let fractions = WorkoutStripLayout.fractions(steps)
            let gap: CGFloat = fractions.count > 24 ? 1 : 2
            for (step, fraction) in zip(steps, fractions) {
                let x = size.width * fraction.start
                let width = max(1, size.width * fraction.width - gap)
                let share: CGFloat = switch step.kind {
                case .work: 1
                case .warmUp, .coolDown: 0.66
                case .recovery: 0.42
                }
                let rect = CGRect(x: x, y: size.height * (1 - share), width: width, height: size.height * share)
                let block = Path(roundedRect: rect, cornerRadius: 2.5)
                if monochrome {
                    var layer = context
                    layer.opacity = step.kind.monochromeOpacity
                    layer.fill(block, with: .foreground)
                } else {
                    context.fill(block, with: .color(step.kind.colour))
                }
            }
            if let progress {
                let x = size.width * min(1, max(0, progress))
                context.fill(Path(CGRect(x: x - 1, y: -3, width: 2, height: size.height + 6)), with: .color(Tokens.Colour.ink))
            }
        }
        .frame(height: height)
        .accessibilityLabel(WorkoutStripLayout.structureLine(steps))
    }
}
