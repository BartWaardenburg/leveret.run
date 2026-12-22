import LeveretCore
import SwiftUI
import UniformTypeIdentifiers

/// The Today tab: the next run, the load of the last 7 days, the last run, and quick actions.
struct TodayView: View {
    let selectTab: (PhoneRootView.TabID) -> Void

    @Environment(LeveretPhoneModel.self) private var model
    @State private var checkInRun: RunRecord?
    @State private var planning: PlannedRun?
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
                if let next = model.nextRun {
                    NextRunCard(run: next, onPlan: { planning = next }, onPair: { showsPairing = true })
                } else {
                    restCard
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
            ToolbarItem(placement: .topBarTrailing) { SyncBadge() }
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
        .navigationDestination(for: String.self) { runId in
            RunReviewView(runId: runId)
        }
    }

    private var restCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Rest day")
                .displayFont(24)
                .foregroundStyle(Tokens.Colour.ink)
            Button("Open plan") { selectTab(.plan) }
                .scaledFont(15, weight: .semibold)
                .tint(Tokens.Colour.olive)
        }
        .leveretCard()
    }
}

/// The next planned run with its workout strip and the watch state.
private struct NextRunCard: View {
    let run: PlannedRun
    let onPlan: () -> Void
    let onPair: () -> Void

    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .firstTextBaseline) {
                Text(DayText.relative(run.date, today: model.today))
                    .scaledFont(15, weight: .medium)
                    .foregroundStyle(Tokens.Colour.muted)
                Spacer()
                FamilyPill(family: run.family)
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
            WorkoutStrip(steps: run.steps, height: 34)
            Text(WorkoutStripLayout.structureLine(run.steps))
                .scaledFont(14)
                .foregroundStyle(Tokens.Colour.muted)
                .fixedSize(horizontal: false, vertical: true)
            AdaptiveRow {
                Readout(value: RunFormat.duration(seconds: run.plannedSeconds), label: "Time")
                Readout(value: RunFormat.fixed(LeveretPhoneModel.estimatedKm(run), digits: 1), unit: "km", label: "Distance")
                Readout(value: "\(Int(LeveretPhoneModel.estimatedLoad(run)))", label: "Load")
            }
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
        run.steps.first { $0.kind == .work && $0.target.text != nil }?.target.text
    }

    @ViewBuilder private var watchState: some View {
        if let watch = model.watch, run.isOnServer {
            Label("On Watch", systemImage: "checkmark")
                .accessibilityLabel("On \(watch.deviceLabel)")
                .scaledFont(14, weight: .medium)
                .foregroundStyle(Tokens.Colour.olive)
        } else if model.watch == nil {
            GlassPill("Send to Watch", systemImage: "applewatch", prominent: true, action: onPair)
        } else {
            Label("On iPhone only", systemImage: "iphone")
                .scaledFont(14, weight: .medium)
                .foregroundStyle(Tokens.Colour.muted)
        }
    }
}

/// The kilometers and the load of each of the last 7 days.
private struct VolumeCard: View {
    let days: [DayVolume]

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
            if typeSize.isAccessibilitySize {
                CompareGrid {
                    CompareHeader(name: "Day", columns: ["Km", "Load"])
                    ForEach(days) { day in
                        CompareRow(
                            name: weekday(day.date),
                            columns: ["Km", "Load"],
                            values: [RunFormat.fixed(day.km, digits: 1), "\(Int(day.load))"],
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
                    Text(day.load > 0 ? "\(Int(day.load))" : " ")
                        .scaledFont(10)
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
                .accessibilityLabel("\(weekday(day.date)), \(RunFormat.fixed(day.km, digits: 1)) kilometers, load \(Int(day.load))")
            }
        }
    }

    private var totals: some View {
        FactLine("\(RunFormat.fixed(days.reduce(0) { $0 + $1.km }, digits: 1)) km", "Load \(Int(days.reduce(0) { $0 + $1.load }))")
            .scaledFont(14)
            .foregroundStyle(Tokens.Colour.ink)
    }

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
                        Text(run.displayTitle)
                            .scaledFont(17, weight: .semibold)
                            .foregroundStyle(Tokens.Colour.ink)
                        FactLine(
                            DayText.relative(run.day, today: model.today),
                            "\(RunFormat.distance(meters: run.distanceM, unit: model.settings.distanceUnit)) \(model.settings.distanceUnit.rawValue)",
                            RunFormat.duration(seconds: Double(run.durationSec))
                        )
                            .scaledFont(14)
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                    Spacer(minLength: 0)
                    VStack(alignment: .trailing, spacing: 0) {
                        if let inTarget {
                            Text("\(Int((inTarget * 100).rounded()))%")
                                .scaledFont(24, weight: .semibold)
                                .foregroundStyle(Tokens.Colour.deepOlive)
                            Text("in target")
                                .scaledFont(12)
                                .foregroundStyle(Tokens.Colour.muted)
                        } else if let power = run.averagePowerW {
                            Text("\(Int(power))")
                                .scaledFont(24, weight: .semibold)
                                .foregroundStyle(Tokens.Colour.deepOlive)
                            Text("avg W")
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
        .task(id: run.id) {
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
            HStack(spacing: 10) {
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
                    Readout(value: contexts.sleep.latest?.value.map(RecoveryContextSheet.sleep) ?? "-", label: "Sleep", size: 20)
                    Readout(value: contexts.restingHeartRate.latest?.value.map { "\(Int($0.rounded()))" } ?? "-", unit: "bpm", label: "Resting HR", size: 20)
                    Readout(value: contexts.hrv.latest?.value.map { "\(Int($0.rounded()))" } ?? "-", unit: "ms", label: "HRV", size: 20)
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
            Text("Sign in again to sync. Leveret keeps the data on this iPhone.")
                .scaledFont(15)
                .foregroundStyle(Tokens.Colour.muted)
                .fixedSize(horizontal: false, vertical: true)
            GlassPill("Sign in", systemImage: "person.badge.key", prominent: true, action: onSignIn)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .leveretCard()
    }
}
