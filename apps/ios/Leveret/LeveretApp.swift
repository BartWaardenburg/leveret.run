import Combine
import LeveretCore
import SwiftUI

/// The entry point of the phone application.
///
/// The application owns the store, the links to the watch and Apple Health, and the system surfaces:
/// the Home Screen widgets and the Live Activity.
@main
struct LeveretApp: App {
    @State private var model = LeveretPhoneModel()
    @State private var bridges = PhoneBridges()
    @State private var surfaces = PhoneSystemSurfaces()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            PhoneRootView()
                .offersOtherDevice()
                .environment(model)
                .task { await launch() }
                .onReceive(Self.newDay) { _ in model.dayMayHaveChanged() }
                .onChange(of: model.isDownloading) { _, isDownloading in
                    UIApplication.shared.isIdleTimerDisabled = isDownloading
                }
        }
        .onChange(of: scenePhase) { _, phase in
            guard !Self.hostsTests else { return }
            surfaces.scenePhaseChanged(phase, model: model)
            if phase == .active {
                model.becameActive()
                bridges.sceneBecameActive(model: model)
            }
        }
    }

    /// Midnight, or a change of the time zone. The system can post both on another thread.
    private static let newDay = Publishers.Merge(
        NotificationCenter.default.publisher(for: .NSCalendarDayChanged),
        NotificationCenter.default.publisher(for: .NSSystemTimeZoneDidChange)
    )
    .receive(on: DispatchQueue.main)

    /// `true` while the app only hosts the unit tests. The app then reads no session and starts no link.
    private static let hostsTests = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil

    /// Connects the system surfaces and the bridges to the store, then loads the store.
    private func launch() async {
        guard !Self.hostsTests else { return }
        let surfaces = surfaces
        model.sharedStateDidChange = { [weak model] in
            guard let model else { return }
            surfaces.modelChanged(model)
        }
        model.accountWillChange = { surfaces.accountWillChange() }
        bridges.start(model: model)
        await model.start()
    }
}

/// The four tabs of the phone: Today, Plan, Runs and Fitness.
///
/// The tab bar floats on Liquid Glass and shrinks while the runner scrolls down.
struct PhoneRootView: View {
    enum TabID: Hashable {
        case today, plan, runs, fitness

        /// The tab of a `leveret://` link.
        init(_ link: PhoneDeepLink) {
            switch link {
            case .today: self = .today
            case .plan: self = .plan
            case .runs: self = .runs
            case .fitness: self = .fitness
            }
        }
    }

    @Environment(LeveretPhoneModel.self) private var model
    @State private var selection: TabID = .today

    var body: some View {
        switch model.mode {
        case .starting: Tokens.Colour.canvas.ignoresSafeArea()
        case .signedOut: NavigationStack { SignInView() }.tint(Tokens.Colour.deepOlive)
        case .demo, .live: tabs
            // A new session starts on Today.
            .onDisappear { selection = .today }
        }
    }

    private var tabs: some View {
        TabView(selection: $selection) {
            Tab("Today", systemImage: "sun.horizon", value: TabID.today) {
                TabStack { TodayView(selectTab: { selection = $0 }) }
            }
            Tab("Plan", systemImage: "calendar", value: TabID.plan) {
                TabStack { PlanWeekView() }
            }
            Tab("Runs", systemImage: "list.bullet.rectangle", value: TabID.runs) {
                TabStack { RunsListView() }
            }
            Tab("Fitness", systemImage: "chart.xyaxis.line", value: TabID.fitness) {
                TabStack { FitnessView() }
            }
        }
        .tabBarMinimizeBehavior(.onScrollDown)
        .onOpenURL { url in
            if let link = PhoneDeepLink.tab(for: url) { selection = TabID(link) }
        }
        .tint(Tokens.Colour.selection)
        .alert(
            model.errorMessage == LeveretPhoneModel.deletionNotConfirmed ? "Not confirmed" : "Not saved",
            isPresented: Binding(get: { model.errorMessage != nil && model.openForms.isEmpty }, set: { if !$0 { model.errorMessage = nil } })
        ) {
            Button("Close", role: .cancel) { model.errorMessage = nil }
        } message: {
            Text(model.errorMessage ?? "")
        }
    }
}

/// The sync state while it matters: a dot and a word. A synced or idle phone shows nothing.
struct SyncBadge: View {
    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        if let state {
            if model.mode == .demo {
                Menu {
                    Button("Sign in", systemImage: "person.badge.key") { model.leaveDemo() }
                } label: {
                    badge(state).frame(minHeight: PhoneLayout.touchTarget).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(state.title)
            } else {
                badge(state)
            }
        }
    }

    private func badge(_ state: ShownState) -> some View {
        HStack(spacing: 6) {
            Circle().fill(state.colour).frame(width: 6, height: 6)
            Text(state.title).scaledFont(13, weight: .medium).lineLimit(1)
        }
        .fixedSize()
        .foregroundStyle(Tokens.Colour.muted)
        .accessibilityElement(children: .combine)
    }

    private enum ShownState {
        case notStored, demo, offline, syncing

        var title: String {
            switch self {
            case .notStored: "Not stored"
            case .demo: "Demo"
            case .offline: "Offline"
            case .syncing: "Syncing"
            }
        }

        var colour: Color {
            switch self {
            case .notStored: Tokens.Colour.deepHeather
            case .demo, .offline: Tokens.Colour.ochre
            case .syncing: Tokens.Colour.muted
            }
        }
    }

    private var state: ShownState? {
        if model.storageWarning != nil { return .notStored }
        if model.mode == .demo { return .demo }
        if !model.mapNetwork.isConnected { return .offline }
        switch model.sync {
        case .syncing: return .syncing
        case .offline: return .offline
        case .idle, .synced: return nil
        }
    }
}

#Preview {
    PhoneRootView().environment(LeveretPhoneModel.demo())
}
