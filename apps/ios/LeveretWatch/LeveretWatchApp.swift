import LeveretCore
import SwiftUI

/// The entry point of the watch application.
@main
struct LeveretWatchApp: App {
    var body: some Scene {
        WindowGroup {
            WatchHomeView()
        }
    }
}

/// The first screen of the watch application.
///
/// It shows the active step of a fixed sample workout. The number proves that the `LeveretCore` package links.
struct WatchHomeView: View {
    private static let sampleSteps = [
        WorkoutStep(name: "Warm-up", end: .seconds(600)),
        WorkoutStep(name: "Rep", end: .seconds(120), targetPower: PowerRange(lower: 300, upper: 320)),
        WorkoutStep(name: "Cool-down", end: .seconds(300)),
    ]

    private let stepIndex = activeStepIndex(in: sampleSteps, at: 650)

    var body: some View {
        VStack(spacing: 6) {
            Text("Leveret")
                .font(Tokens.Font.display(size: 22))
                .foregroundStyle(Tokens.Colour.ink)
            Text(stepIndex.map { "Step \($0 + 1)" } ?? "No step")
                .font(Tokens.Font.display(size: 34))
                .foregroundStyle(Tokens.Colour.olive)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Tokens.Colour.sand)
    }
}

#Preview {
    WatchHomeView()
}
