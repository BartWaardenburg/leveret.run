import SwiftUI
import WatchKit

/// The entry point of the watch application.
///
/// The application pairs the watch, lists the prepared runs and records runs.
/// The pod spike of ADR 0005 stays available from the run list.
@main
struct LeveretWatchApp: App {
    @WKApplicationDelegateAdaptor private var delegate: WatchAppDelegate

    var body: some Scene {
        WindowGroup {
            RootView()
        }
    }
}
