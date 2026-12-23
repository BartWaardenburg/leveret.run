import LeveretCore
import SwiftUI
import UniformTypeIdentifiers

/// The Today tab: the workouts for a day without a run, the next run, the load of the last 7 days, the last run, and quick actions.
struct TodayView: View {
    let selectTab: (PhoneRootView.TabID) -> Void

    @Environment(LeveretPhoneModel.self) private var model
    @State private var checkInRun: RunRecord?
    @State private var planning: ScheduledRun?
    @State private var showsPairing = false
    @State private var showsImporter = false
    @State private var showsRecovery = false
    @State private var showsSignIn = false

    var body: some View {
        ScrollView {
            VStack(spacing: PhoneLayout.gutter) {
                if model.signInRequired {
                    SessionExpiredCard { showsSignIn = true }
                }
                PlanBannerView()
                if model.isTodayOpen { TodayWorkoutCard { selectTab(.plan) } }
                switch model.todayState {
                // The card of the next run or of the suggested workouts tells about these days.
                case .planned, .open: EmptyView()
                case .done: DayCard(title: "Planned run done") { selectTab(.plan) }
                case .recorded: DayCard(title: "No run planned") { selectTab(.plan) }
                }
                if let next = model.nextRun {
                    NextRunCard(run: next, onPlan: { planning = next }, onPair: { showsPairing = true })
                }
                if let proposal = model.cpProposal, let fit = model.cpFit {
                    CpConsentCard(proposal: proposal, fit: fit)
                }
                VolumeCard(days: model.lastSevenDays)
                if !model.recovery.isEmpty {
                    RecoverySummaryCard { showsRecovery = true }
                }
                if let last = model.runs.first {
                    LastRunCard(run: last, onCheckIn: { checkInRun = last })
                }
                AdaptiveRow(spacing: 10) {
                    GlassPill(model.watch == nil ? "Pair Watch" : "Watch", systemImage: "applewatch") { showsPairing = true }
                    GlassPill("Import FIT", systemImage: "plus") { showsImporter = true }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(PhoneLayout.gutter)
        }
        .leveretScreen()
        .refreshable { await model.refresh() }
        .navigationTitle("Today")
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                LeveretLogo().frame(width: 28, height: 28)
            }
            ToolbarItem(placement: .topBarTrailing) { SyncBadge() }.sharedBackgroundVisibility(.hidden)
        }
        .sheet(item: $checkInRun) { run in
            CheckInSheet(run: run)
        }
        .sheet(item: $planning) { run in
            PlanAndSendSheet(run: run)
        }
        .sheet(isPresented: $showsRecovery) { RecoveryContextSheet() }
        .sheet(isPresented: $showsSignIn) {
            NavigationStack { SignInView() }
        }
        .sheet(isPresented: $showsPairing) {
            NavigationStack { WatchPairingView() }
        }
        .fileImporter(isPresented: $showsImporter, allowedContentTypes: [UTType(filenameExtension: "fit") ?? .data]) { result in
            if case let .success(url) = result {
                Task { await model.importFit(from: url) }
            }
        }
        .runReviewDestination()
    }
}

/// The state of a day without an open workout, with a link to the plan.
private struct DayCard: View {
    let title: String
    let onOpenPlan: () -> Void

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .displayFont(24)
                .foregroundStyle(Tokens.Colour.ink)
            // The unreadable run can be the one of today.
            UnreadableNotice(.plannedRun, model.unreadableCount(.scheduledRuns))
            Button("Open plan", action: onOpenPlan)
                .scaledFont(15, weight: .semibold)
                .tint(Tokens.Colour.olive)
                .frame(minHeight: PhoneLayout.touchTarget)
        }
        .leveretCard()
    }
}

/// The workouts that the server suggests for a day without a run, each with `Add`.
///
/// A phone that cannot ask the server shows a rest day.
private struct TodayWorkoutCard: View {
    let onOpenPlan: () -> Void

    @Environment(LeveretPhoneModel.self) private var model

    private static let columns = ["Time min", "Load"]

    var body: some View {
        content.task(id: model.suggestionRequest) { await model.loadSuggestions() }
    }

    @ViewBuilder private var content: some View {
        if model.suggestionRequest == nil {
            if model.scheduleState == .unread, model.canReachPlan { card { loading } } else { DayCard(title: "Rest day", onOpenPlan: onOpenPlan) }
        } else {
            switch model.suggestions {
            case .idle, .loading: card { loading }
            case .failed:
                card {
                    Label("Not loaded", systemImage: "exclamationmark.triangle")
                        .scaledFont(15)
                        .foregroundStyle(Tokens.Colour.deepHeather)
                    GlassPill("Retry", systemImage: "arrow.clockwise") { Task { await model.loadSuggestions() } }
                }
            case let .loaded(answer):
                if answer.candidates.isEmpty { DayCard(title: "Rest day", onOpenPlan: onOpenPlan) } else {
                    card {
                        UnreadableNotice(.run, answer.unreadableIds)
                        table(answer)
                    }
                }
            }
        }
    }

    private var loading: some View { ProgressView().frame(maxWidth: .infinity, minHeight: 80) }

    private func card(@ViewBuilder _ content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(title: "Workout for today", trailing: DayText.short(model.today))
            content()
        }
        .leveretCard()
    }

    private func table(_ answer: TodaySuggestions) -> some View {
        CompareGrid {
            CompareHeader(name: "Workout", columns: Self.columns)
            ForEach(answer.candidates) { candidate in
                Divider().overlay(Tokens.Colour.line)
                CompareRow(
                    name: candidate.workout.name,
                    columns: Self.columns,
                    values: [
                        candidate.totals.seconds.map { RunFormat.fixed($0 / 60, digits: 0) } ?? "-",
                        candidate.totals.load.map { RunFormat.fixed($0, digits: 0) } ?? "-",
                    ],
                    strongColumn: 1
                )
                if !candidate.steps.isEmpty { WorkoutStrip(steps: candidate.steps, height: 14) }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) {
                        FamilyPill(family: candidate.workout.family)
                        Spacer(minLength: 0)
                        addButton(candidate, on: answer.date)
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        FamilyPill(family: candidate.workout.family)
                        addButton(candidate, on: answer.date)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }

    @ViewBuilder
    private func addButton(_ candidate: WorkoutCandidate, on date: String) -> some View {
        if model.isWriting(on: date) {
            ProgressView().frame(minHeight: PhoneLayout.touchTarget)
        } else {
            Button("Add") { Task { await model.addSuggestion(candidate, for: date) } }
                .buttonStyle(CompactCapsuleStyle())
                .accessibilityLabel("Add \(candidate.workout.name)")
        }
    }
}

/// The next planned run with its workout strip and the watch state.
private struct NextRunCard: View {
    let run: ScheduledRun
    let onPlan: () -> Void
    let onPair: () -> Void

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            FamilyLine(family: run.family) {
                Text(DayText.relative(run.date, today: model.today))
                    .scaledFont(15, weight: .medium)
                    .foregroundStyle(Tokens.Colour.muted)
            }
            Text(run.name)
                .displayFont(30)
                .foregroundStyle(Tokens.Colour.ink)
                .fixedSize(horizontal: false, vertical: true)
            if let target = workTarget {
                Text("Target \(target)")
                    .scaledFont(14, weight: .medium)
                    .foregroundStyle(Tokens.Colour.muted)
            }
            if let route = model.routes.first(where: { $0.id == run.routeId }) {
                AdaptiveRow(spacing: 12) {
                    Text(route.name).foregroundStyle(Tokens.Colour.ink)
                    Text(model.units.text(meters: route.distanceM)).foregroundStyle(Tokens.Colour.muted)
                }
                .scaledFont(14, weight: .medium)
            }
            if !run.steps.isEmpty {
                WorkoutStrip(steps: run.steps, height: 34)
                Text(WorkoutStripLayout.structureLine(run.steps, unit: model.units))
                    .scaledFont(14)
                    .foregroundStyle(Tokens.Colour.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if model.lacksPowerTargets(run) { NoPowerTargets() }
            WorkoutTotals(totals: run.totals)
            Divider().overlay(Tokens.Colour.line)
            AdaptiveRow(spacing: 12) {
                watchState
                Spacer(minLength: 0)
                GlassPill("Plan", systemImage: "slider.horizontal.3", action: onPlan)
            }
        }
        .leveretCard()
    }

    /// The target of the first work step, for example `285-300 W`, or `nil` for a run without a work target.
    private var workTarget: String? {
        run.steps.lazy.filter { $0.kind == .work }.compactMap { $0.target.text(unit: model.units, power: model.planPowerScale) }.first
    }

    @ViewBuilder private var watchState: some View {
        if let watch = model.watch {
            let isThere = model.isOnWatch(run)
            Label(isThere ? "On Watch" : "Not on Watch yet", systemImage: isThere ? "checkmark" : "applewatch")
                .accessibilityLabel(isThere ? "On \(watch.deviceLabel)" : "Not on \(watch.deviceLabel) yet")
                .scaledFont(14, weight: .medium)
                .foregroundStyle(isThere ? Tokens.Colour.olive : Tokens.Colour.muted)
        } else {
            GlassPill("Pair Watch", systemImage: "applewatch", prominent: true, action: onPair)
        }
    }
}

/// The kilometers and the load of each of the last 7 days.
private struct VolumeCard: View {
    let days: [DayVolume]

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let maxKm = max(days.map(\.km).max() ?? 1, 1)
        VStack(alignment: .leading, spacing: 12) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) {
                    SectionTitle(title: "Last 7 days")
                    totals.fixedSize()
                }
                VStack(alignment: .leading, spacing: 4) {
                    SectionTitle(title: "Last 7 days")
                    totals
                }
            }
            UnreadableNotice(.run, model.unreadableCount(.runs))
            if typeSize.isAccessibilitySize {
                CompareGrid {
                    CompareHeader(name: "Day", columns: [model.units.columnName, "Load"])
                    ForEach(days) { day in
                        CompareRow(
                            name: weekday(day.date),
                            columns: [model.units.columnName, "Load"],
                            values: [model.units.number(km: day.km), loadText(day.load)],
                            strongColumn: 0
                        )
                    }
                }
            } else {
                bars(maxKm: maxKm)
            }
        }
        .leveretCard()
    }

    private func bars(maxKm: Double) -> some View {
        HStack(alignment: .bottom, spacing: 8) {
            ForEach(days) { day in
                VStack(spacing: 4) {
                    Text(day.load?.value == 0 ? " " : loadText(day.load))
                        .scaledFont(11)
                        .foregroundStyle(Tokens.Colour.muted)
                    RoundedRectangle(cornerRadius: 3, style: .continuous)
                        .fill(day.km > 0 ? Tokens.Colour.olive : Tokens.Colour.line.opacity(0.6))
                        .frame(height: max(3, 64 * day.km / maxKm))
                    Text(weekday(day.date))
                        .scaledFont(11)
                        .foregroundStyle(Tokens.Colour.muted)
                }
                .frame(maxWidth: .infinity)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(weekday(day.date)), \(model.units.number(km: day.km)) \(model.units.spokenName), load \(LoadValue.spoken(loadText(day.load)))")
            }
        }
    }

    private var totals: some View {
        let distance = model.units.text(meters: days.reduce(0) { $0 + $1.km } * 1000)
        let total = PlanWeek.total(days.map(\.load))
        return FactLine(distance, "Load \(loadText(total))")
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(distance), load \(LoadValue.spoken(loadText(total)))")
            .scaledFont(14)
            .foregroundStyle(Tokens.Colour.ink)
    }

    private func loadText(_ load: LoadValue?) -> String { load?.text ?? "-" }

    private func weekday(_ date: String) -> String {
        IsoDay.epochDay(date).map(DayText.weekday) ?? ""
    }
}

/// The last run with its main numbers and the share of the work in the target.
private struct LastRunCard: View {
    let run: RunRecord
    let onCheckIn: () -> Void

    @Environment(LeveretPhoneModel.self) private var model
    @State private var inTarget: Double?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            NavigationLink(value: run.id) {
                AdaptiveRow(spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        AdaptiveRow(spacing: 8) {
                            Text(run.displayTitle)
                                .scaledFont(17, weight: .semibold)
                                .foregroundStyle(Tokens.Colour.ink)
                            if run.isRace == true { RaceBadge() }
                        }
                        FactLine(
                            DayText.relative(run.day, today: model.today),
                            model.units.text(meters: run.distanceM),
                            RunFormat.duration(seconds: Double(run.durationSec))
                        )
                            .scaledFont(14)
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                    Spacer(minLength: 0)
                    VStack(alignment: .trailing, spacing: 0) {
                        if let inTarget {
                            Text("\(RunFormat.fixed(inTarget * 100, digits: 0))%")
                                .scaledFont(24, weight: .semibold)
                                .foregroundStyle(Tokens.Colour.deepOlive)
                            Text("in target")
                                .scaledFont(12)
                                .foregroundStyle(Tokens.Colour.muted)
                        } else if let power = run.averagePowerW {
                            Text(model.powerScale(of: run).number(power))
                                .scaledFont(24, weight: .semibold)
                                .foregroundStyle(Tokens.Colour.deepOlive)
                            Text("avg \(model.powerScale(of: run).unit)")
                                .scaledFont(12)
                                .foregroundStyle(Tokens.Colour.muted)
                        }
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            RunSignatureView(signature: run.signature64).frame(height: 30)
            if run.effort == nil {
                GlassPill("Check in", systemImage: "checkmark.circle", prominent: true, action: onCheckIn)
            }
        }
        .leveretCard()
        .task(id: run) {
            guard let detail = await model.detail(for: run.id) else {
                inTarget = nil
                return
            }
            inTarget = model.inTargetShare(detail)
        }
    }
}

/// Asks the runner to accept a new critical power from the fit of the last 90 days, or to keep the value in use.
///
/// Accept and Keep have the same weight, so the card does not push the runner to either answer.
private struct CpConsentCard: View {
    let proposal: CpProposal
    let fit: CriticalPowerFit

    private static let columns = ["Now", "New", "Change"]

    @Environment(LeveretPhoneModel.self) private var model
    @State private var isSending = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("New CP")
                .displayFont(24)
                .foregroundStyle(Tokens.Colour.ink)
            CompareGrid {
                CompareHeader(name: "Measure", columns: Self.columns)
                CompareRow(
                    name: "CP W",
                    columns: Self.columns,
                    values: ["\(proposal.currentWatts)", "\(proposal.fittedWatts)", PlanAdaptationModel.signed(Double(proposal.deltaWatts))],
                    strongColumn: 1
                )
            }
            FactLine("\(fit.effortCount) efforts", "90 days", "Fit error \(RunFormat.fixed(fit.standardErrorPct, digits: 1))%")
                .scaledFont(14)
                .foregroundStyle(Tokens.Colour.muted)
            AdaptiveRow(spacing: 10) {
                GlassPill("Accept") {
                    isSending = true
                    Task {
                        await model.acceptCp(proposal)
                        isSending = false
                    }
                }
                .disabled(isSending)
                GlassPill("Keep") { model.keepCp(proposal) }
                    .disabled(isSending)
            }
        }
        .leveretCard()
    }
}

/// The last sleep, resting heart rate and HRV, with a link to the 30-day context.
private struct RecoverySummaryCard: View {
    let onOpen: () -> Void

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        let contexts = model.recoveryContexts
        Button(action: onOpen) {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    SectionTitle(title: "Recovery")
                    Image(systemName: "chevron.right")
                        .scaledFont(13, weight: .semibold)
                        .foregroundStyle(Tokens.Colour.muted)
                }
                AdaptiveRow {
                    Readout(value: RecoveryMeasure.sleep.nowLowHigh(contexts.sleep)[0], label: "Sleep", size: 20)
                    Readout(value: RecoveryMeasure.restingHeartRate.nowLowHigh(contexts.restingHeartRate)[0], unit: "bpm", label: "Resting HR", size: 20)
                    Readout(value: RecoveryMeasure.hrv.nowLowHigh(contexts.hrv)[0], unit: "ms", label: "HRV", size: 20)
                }
            }
            .leveretCard()
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens the 30-day context")
    }
}

/// The card at the top of Today after the server refused the session. The cached data stays visible.
private struct SessionExpiredCard: View {
    let onSignIn: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Session expired")
                .scaledFont(17, weight: .semibold)
                .foregroundStyle(Tokens.Colour.ink)
            GlassPill("Sign in", systemImage: "person.badge.key", prominent: true, action: onSignIn)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .leveretCard()
    }
}
