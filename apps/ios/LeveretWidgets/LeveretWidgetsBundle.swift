import SwiftUI
import WidgetKit

/// The widgets of Leveret: the fitness widget, the next run widget and the sync Live Activity.
@main
struct LeveretWidgetsBundle: WidgetBundle {
    var body: some Widget {
        FitnessWidget()
        NextRunWidget()
        SyncActivityWidget()
    }
}
