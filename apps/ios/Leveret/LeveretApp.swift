import SwiftUI

/// The entry point of the phone application.
@main
struct LeveretApp: App {
    @State private var model = LeveretPhoneModel()

    var body: some Scene {
        WindowGroup {
            PhoneRootView()
                .environment(model)
                .task { await model.start() }
        }
    }
}

/// The four tabs of the phone: Today, Plan, Runs and Fitness.
///
/// The tab bar floats on Liquid Glass and shrinks while the runner scrolls down.
struct PhoneRootView: View {
    enum TabID: Hashable { case today, plan, runs, fitness }

    @Environment(LeveretPhoneModel.self) private var model
    @State private var selection: TabID = .today

    var body: some View {
        TabView(selection: $selection) {
            Tab("Today", systemImage: "sun.horizon", value: TabID.today) {
                NavigationStack { TodayView(selectTab: { selection = $0 }) }
            }
            Tab("Plan", systemImage: "calendar", value: TabID.plan) {
                NavigationStack { PlanWeekView() }
            }
            Tab("Runs", systemImage: "list.bullet.rectangle", value: TabID.runs) {
                NavigationStack { RunsListView() }
            }
            Tab("Fitness", systemImage: "chart.xyaxis.line", value: TabID.fitness) {
                NavigationStack { FitnessView() }
            }
        }
        .tabBarMinimizeBehavior(.onScrollDown)
        .tint(Tokens.Colour.deepOlive)
        .alert(
            "Not saved",
            isPresented: Binding(get: { model.errorMessage != nil }, set: { if !$0 { model.errorMessage = nil } })
        ) {
            Button("OK", role: .cancel) { model.errorMessage = nil }
        } message: {
            Text(model.errorMessage ?? "")
        }
    }
}

/// The sync state as a small glass label for the navigation bar.
struct SyncBadge: View {
    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(colour).frame(width: 7, height: 7)
            Text(text).font(.system(size: 13, weight: .medium).monospacedDigit())
        }
        .foregroundStyle(Tokens.Colour.ink)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .glassEffect(.regular, in: .capsule)
        .accessibilityElement(children: .combine)
    }

    private var text: String {
        if model.storageWarning != nil { return "Not stored" }
        if model.mode == .demo { return "Demo" }
        switch model.sync {
        case .idle: return "Local"
        case .syncing: return "Syncing"
        case let .synced(date): return "Synced \(date.formatted(date: .omitted, time: .shortened))"
        case .offline: return "Offline"
        }
    }

    private var colour: Color {
        if model.storageWarning != nil { return Tokens.Colour.deepHeather }
        if model.mode == .demo { return Tokens.Colour.ochre }
        switch model.sync {
        case .synced: return Tokens.Colour.olive
        case .offline: return Tokens.Colour.deepHeather
        default: return Tokens.Colour.muted
        }
    }
}

#Preview {
    PhoneRootView().environment(LeveretPhoneModel.demo())
}
