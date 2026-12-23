/// A kind of stored item that the server can fail to read, with the notice for the screen that lacks it.
/// The names are the ones of `apps/web/src/app/view.ts`.
public enum UnreadableItem: Hashable, Sendable, CaseIterable {
    case run, plannedRun, route, stretch, shoe, workout, time, criticalPower, setting

    /// For example `1 run cannot be read`, or `nil` when the server could read each item.
    public func notice(_ count: Int) -> String? {
        guard count > 0 else { return nil }
        let (one, more) = names
        return "\(count) \(count == 1 ? one : more) cannot be read"
    }

    private var names: (one: String, more: String) {
        switch self {
        case .run: ("run", "runs")
        case .plannedRun: ("planned run", "planned runs")
        case .route: ("route", "routes")
        case .stretch: ("stretch", "stretches")
        case .shoe: ("shoe", "shoes")
        case .workout: ("workout", "workouts")
        case .time: ("time", "times")
        case .criticalPower: ("critical power", "critical powers")
        case .setting: ("critical power setting", "critical power settings")
        }
    }
}
