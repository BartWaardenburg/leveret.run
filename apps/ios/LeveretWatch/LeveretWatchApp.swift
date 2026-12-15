import SwiftUI

/// The entry point of the watch application.
///
/// The application shows the pod spike of ADR 0005 until the run screen exists.
@main
struct LeveretWatchApp: App {
    var body: some Scene {
        WindowGroup {
            SpikeView()
        }
    }
}
