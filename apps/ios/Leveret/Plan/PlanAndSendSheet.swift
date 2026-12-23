import LeveretCore
import SwiftUI

/// One scheduled run: the steps with their targets, the day, the route, and the state on the watch.
///
/// The server holds the day and the route. The sheet says `On Watch` only after the watch reported this revision
/// of the run, and `Route on Watch` only after it reported the route file.
struct PlanAndSendSheet: View {
    /// The run at the time that the sheet opened.
    let run: ScheduledRun

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// The chosen day, or `nil` for the day of the run.
    @State private var date: String?
    /// The chosen route, or `nil` before a choice. The inner `nil` is no route.
    @State private var routeId: String??
    @State private var isSaving = false
    @State private var showsPairing = false
    @State private var showsCatalogue = false
    @State private var removing: ScheduledRun?
    @State private var sheet = UUID()
    /// `true` while the settings that this sheet opened have values that are not saved.
    @State private var hasUnsavedValues = false
    /// The run that the runner saw before the choice of a day or a route.
    @State private var opened: ScheduledRun

    init(run: ScheduledRun) {
        self.run = run
        _opened = State(initialValue: run)
    }

    /// The run as the store has it now. A conflict or a skip changes it while the sheet is open.
    private var current: ScheduledRun { model.scheduledRun(id: run.id) ?? run }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: PhoneLayout.gutter) {
                    PlanBannerView()
                    VStack(alignment: .leading, spacing: 12) {
                        FamilyLine(family: current.family) {
                            Text(current.name)
                                .displayFont(26)
                                .foregroundStyle(Tokens.Colour.ink)
                                .strikethrough(current.status == .skipped, color: Tokens.Colour.muted)
                        }
                        WorkoutTotals(totals: current.totals)
                        if !current.steps.isEmpty { WorkoutStrip(steps: current.steps, height: 30) }
                    }
                    .leveretCard()
                    if model.lacksPowerTargets(current) { NoPowerTargets().leveretCard() }
                    if !current.steps.isEmpty { WorkoutStepsTable(steps: current.steps).leveretCard() }
                    placeSection
                    if current.status != .done { watchSection }
                }
                .padding(PhoneLayout.gutter)
            }
            .leveretScreen()
            .navigationTitle(DayText.relative(current.date, today: model.today))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbar }
            .sheet(isPresented: $showsPairing) { NavigationStack { WatchPairingView() } }
            .sheet(isPresented: $showsCatalogue) { WorkoutCatalogueSheet(date: current.date, replacing: current) }
        }
        .environment(\.hasUnsavedValues, $hasUnsavedValues)
        .interactiveDismissDisabled(hasUnsavedValues || hasChanges || isSaving)
        .closesPlanSheet(sheet, of: run)
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                Button("Pick workout", systemImage: "square.grid.2x2") { showsCatalogue = true }
                SkipButton(run: current)
                UnlockButton(run: current)
                Button("Remove", systemImage: "trash", role: .destructive) { removing = current }
            } label: {
                Image(systemName: "ellipsis")
            }
            .accessibilityLabel("Workout actions")
            .removeDialog($removing, at: removing?.id)
            .disabled(!model.canEdit(current))
        }
        ToolbarItem(placement: .confirmationAction) {
            if isSaving {
                ProgressView()
            } else {
                Button("Save") {
                    isSaving = true
                    Task {
                        let isStored = await model.change(current, openedAs: opened, date: shownDate, routeId: shownRouteId, closing: sheet)
                        // The banner tells about the change of the other device, and the sheet shows it. A second save wins.
                        if !isStored, model.planBanner == .conflict { opened = current }
                        isSaving = false
                    }
                }
                .disabled(!hasChanges || !model.canEdit(current))
            }
        }
    }

    private var placeSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(title: "Day")
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(days, id: \.self) { day in
                        ChoiceChip(title: DayText.relative(day, today: model.today), isSelected: day == shownDate) { date = day }
                    }
                }
            }
            SectionTitle(title: "Route")
            // A menu does not follow the height of a label with more lines, so a hidden copy of the label sets it.
            routeLabel.hidden().accessibilityHidden(true).frame(maxWidth: .infinity, alignment: .leading).overlay { routeMenu }
        }
        .leveretCard()
        .disabled(!model.canEdit(current))
    }

    private var routeMenu: some View {
        Menu {
            Picker("Route", selection: Binding(get: { shownRouteId }, set: { routeId = .some($0) })) {
                Text("No route").tag(String?.none)
                ForEach(model.routes) { Text(title($0)).tag(Optional($0.id)) }
            }
        } label: {
            routeLabel
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .contentShape(Rectangle())
        }
        .tint(Tokens.Colour.deepOlive)
        .accessibilityLabel("Route, \(routeTitle)")
    }

    private var routeLabel: some View {
        HStack(spacing: 8) {
            Text(routeTitle)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
            Image(systemName: "chevron.up.chevron.down").scaledFont(12, weight: .semibold)
        }
        .scaledFont(16)
        .frame(minHeight: PhoneLayout.touchTarget)
    }

    private var routeTitle: String { model.routes.first { $0.id == shownRouteId }.map(title) ?? "No route" }

    private func title(_ route: RouteRecord) -> String { "\(route.name), \(model.units.text(meters: route.distanceM))" }

    /// The days from today to the end of the week of the run, with the day of the run itself.
    private var days: [String] {
        let week = PlanWeek.dates(weekContaining: max(current.date, model.today))
        return Set(week.filter { $0 >= model.today } + [current.date]).sorted()
    }

    @ViewBuilder private var watchSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(title: "Watch")
            if model.watch == nil {
                GlassPill("Pair Watch", systemImage: "applewatch", prominent: true) { showsPairing = true }
            } else {
                receipt(model.isOnWatch(current), yes: "On Watch", no: "Not on Watch yet")
                if current.routeId != nil {
                    receipt(model.isRouteOnWatch(current), yes: "Route on Watch", no: "Route not on Watch yet")
                }
            }
        }
        .scaledFont(15, weight: .medium)
        .leveretCard()
    }

    private func receipt(_ isThere: Bool, yes: String, no: String) -> some View {
        Label(isThere ? yes : no, systemImage: "applewatch")
            .foregroundStyle(isThere ? Tokens.Colour.olive : Tokens.Colour.muted)
    }

    private var shownDate: String { date ?? current.date }

    private var shownRouteId: String? { routeId ?? current.routeId }

    private var hasChanges: Bool { shownDate != current.date || shownRouteId != current.routeId }
}
