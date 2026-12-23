import LeveretCore
import SwiftUI
import WatchKit

// MARK: - Pages

/// The pages of a live run under the Digital Crown: the live screen, and one step of the Crown for each page after it.
///
/// Only the page in view exists, so the other pages cost nothing in the clock of one second. The Crown always turns
/// the page, and a finger scrolls a list. The Paper boards are A3-02, A3-05 and A3-06.
struct CrownPages: View {
    let session: RunSession
    @Binding var place: Double
    @Environment(\.isLuminanceReduced) private var isDimmed

    private var index: Int { min(max(WatchNumber.whole(place) ?? 0, 0), session.pages.count - 1) }

    var body: some View {
        let page = session.pages[index]
        ZStack {
            switch page {
            case .live where session.race != nil: RaceLiveView(session: session)
            case .live: LiveRunView(session: session)
            case .upNext: UpNextView(session: session)
            case .repLaps: RepLapsView(session: session)
            case .splits where session.race != nil: RaceSplitsView(session: session)
            case .splits: SplitsView(session: session)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .animation(isDimmed ? nil : .easeOut(duration: 0.15), value: page)
        .focusable()
        .focusEffectDisabled()
        .digitalCrownRotation(
            $place, from: 0, through: Double(session.pages.count - 1), by: 1, sensitivity: .low, isContinuous: false,
            isHapticFeedbackEnabled: true
        )
        .accessibilityScrollAction { edge in
            switch edge {
            case .bottom: place = Double(min(index + 1, session.pages.count - 1))
            case .top: place = Double(max(index - 1, 0))
            default: break
            }
        }
    }
}

/// The card of a lap or of a press without a marker, at the bottom of a page.
struct RunCard: View {
    let session: RunSession

    var body: some View {
        if let card = session.completedCard {
            CompletedStepCard(summary: card, title: session.stepTitle(of: card), display: session.display)
        } else if session.markerFlash == .noMarker {
            NoMarkerCard().fixedSize(horizontal: false, vertical: true)
        }
    }
}

extension RunSession {
    /// `true` while a ``RunCard`` has something to show.
    var showsCard: Bool { completedCard != nil || markerFlash == .noMarker }
}

/// The frame of a page: the title on the row of the system clock, the strip, the rows, and the last row.
///
/// Each page keeps the news of the run in view: a target alert takes the title for some seconds, a full disk takes the
/// strip, and the button of a low battery takes the last row. The card of a lap takes the last row and the rows of the
/// table above it that it needs, so no row shows half.
private struct RunPage<Rows: View, Footer: View>: View {
    let session: RunSession
    let title: String
    /// The second part of the title in a dimmer colour, such as the target of the reps.
    var detail: String?
    @ViewBuilder let rows: () -> Rows
    @ViewBuilder let footer: () -> Footer
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        ClockRowScreen {
            DoubleTapTarget(session: session) {
                if let alert = session.targetAlertText {
                    TargetAlertLabel(alert: alert, size: 12)
                } else {
                    HStack(spacing: 5) {
                        MicroLabel(title, size: 11, colour: Tokens.Watch.label.dimmed(isDimmed), role: .live)
                        if let detail {
                            MicroLabel(detail, size: 11, colour: Tokens.Watch.label.opacity(0.6).dimmed(isDimmed), role: .live)
                        }
                    }
                }
            }
        } content: {
            VStack(alignment: .leading, spacing: 4) {
                if !session.plan.steps.isEmpty || session.race != nil || session.isUnprotected { RunStrip(session: session) }
                rows()
                    .frame(maxHeight: .infinity, alignment: .top)
                if session.showsCard {
                    RunCard(session: session)
                } else {
                    SaveNowRow(session: session, footer: footer)
                }
            }
            // The rows of a table have a fixed height, so the text of a table grows only a little.
            .environment(\.liveTextLimit, 1.12)
        }
    }
}

/// The workout, the course or a full disk, in the row under the title.
struct RunStrip: View {
    let session: RunSession
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        if session.isUnprotected {
            // The warning takes the place of the strip, so the last row stays on the smallest case.
            NoBackupLabel()
        } else if let race = session.race {
            CourseBar(race: race, progress: session.projection?.progress ?? 0)
                .frame(height: 10)
        } else {
            WorkoutStrip(plan: session.plan, activeIndex: session.recorder.state.activeStepIndex, progress: session.stepProgress)
                .frame(height: 7)
                .opacity(session.plan.steps.isEmpty ? 0 : 1)
        }
    }
}

/// The warning of a run that a crash would lose.
struct NoBackupLabel: View {
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        MicroLabel("No backup", size: 10, colour: Tokens.Watch.under.dimmed(isDimmed), role: .live)
    }
}

/// The last row of a page. At a low battery, the button that ends the run takes its place.
struct SaveNowRow<Footer: View>: View {
    let session: RunSession
    @ViewBuilder let footer: () -> Footer

    var body: some View {
        if session.battery.offersSaveNow {
            SaveNowPill(battery: session.battery) {
                Task { await session.end() }
            }
            // On the live screen, a card covers this part for some seconds.
            .opacity(session.showsCard ? 0 : 1)
        } else {
            footer()
        }
    }
}

/// The text of a target alert, such as `Over` and `303 W`.
struct TargetAlertText: Equatable {
    let zone: TargetZoneStatus
    let value: String
}

/// A target alert in the title of a page, in the colour of the zone.
struct TargetAlertLabel: View {
    let alert: TargetAlertText
    let size: CGFloat
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        let colour = zoneColour(alert.zone).dimmed(isDimmed)
        HStack(spacing: 4) {
            Image(systemName: alert.zone == .over ? "arrow.up" : "arrow.down")
                .watchFont(.text(.heavy), size: size - 1, role: .live)
                .foregroundStyle(colour)
            MicroLabel("\(alert.zone == .over ? "Over" : "Under") \(alert.value)", size: size, colour: colour, role: .live)
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Up next

/// The rest of a workout: the active step, the next one on a card, the later ones in a table, and what is left.
/// The Paper board is A3-02, screen 1.
private struct UpNextView: View {
    let session: RunSession
    @Environment(\.isLuminanceReduced) private var isDimmed

    private var display: WatchDisplay { session.display }
    private var active: Int? { session.recorder.state.activeStepIndex }

    var body: some View {
        RunPage(session: session, title: active.map { "Now: \(session.stepTitle($0))" } ?? "Workout done") {
            // A small case takes a smaller text and closer rows before it loses the table. With the button of a low
            // battery it has no height for a row at all.
            ViewThatFits(in: .vertical) {
                ForEach([1.12, 1, 0.9], id: \.self) { limit in
                    steps(hasTable: true).environment(\.liveTextLimit, limit)
                }
                steps(hasTable: true).environment(\.liveTextLimit, 0.9).environment(\.isLiveTextCompact, true)
                steps(hasTable: false)
            }
        } footer: {
            if let left {
                VStack(spacing: 3) {
                    Hairline()
                    HStack(alignment: .firstTextBaseline) {
                        MicroLabel(left.label, size: 10, colour: Tokens.Watch.label.dimmed(isDimmed), role: .live)
                        Spacer(minLength: 4)
                        Text(left.value)
                            .watchFont(.number, size: 16, role: .live)
                            .foregroundStyle(Color.white.dimmed(isDimmed))
                            .contentTransition(.identity)
                    }
                    .padding(.horizontal, 8 * WatchCase.unit)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    private func steps(hasTable: Bool) -> some View {
        LiveRows {
            now
            if let active {
                NextStepCard(session: session, index: active + 1)
                if hasTable, session.plan.steps.indices.contains(active + 2) {
                    LaterSteps(session: session, first: active + 2)
                }
            }
        }
    }

    private var now: some View {
        let remaining = session.stepRemaining
        return HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(remaining.value)
                .watchFont(.number, size: 24, role: .live)
                .foregroundStyle(Color.white.dimmed(isDimmed))
                .contentTransition(.identity)
            MicroLabel(remaining.label, size: 9, colour: Tokens.Watch.label.dimmed(isDimmed), role: .live)
            Spacer(minLength: 4)
            if let target = session.activeStep.map(\.target).flatMap(display.targetText) {
                Text(target)
                    .watchFont(.text(.medium), size: 12.5, role: .live)
                    .foregroundStyle(Tokens.Watch.label.dimmed(isDimmed))
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        .padding(.horizontal, 2)
        .accessibilityElement(children: .combine)
    }

    /// The time, the distance or the number of steps that is left. See ``WorkoutLeft``.
    private var left: (label: String, value: String)? {
        guard let active, let remaining = session.recorder.state.remaining else { return nil }
        switch WorkoutLeft(steps: session.plan.steps, activeIndex: active, remaining: remaining) {
        case let .seconds(seconds): return ("Workout left", WatchFormat.countdown(seconds))
        case let .meters(meters):
            let distance = display.stepDistance(meters)
            return ("Workout left", "\(distance.value) \(distance.unit)")
        case let .steps(count): return ("Steps left", "\(count)")
        case nil: return nil
        }
    }
}

extension RunSession {
    /// The time or the distance that a step takes, such as `2:00`, `400 m` or `Open`.
    func lengthText(of step: PreparedStep) -> String {
        switch step.end {
        case let .time(seconds): return WatchFormat.countdown(seconds)
        case let .distance(meters):
            let distance = display.stepDistance(meters)
            return "\(distance.value) \(distance.unit)"
        case .button: return "Open"
        }
    }
}

/// The next step of a workout, or the end of it after the last step.
private struct NextStepCard: View {
    let session: RunSession
    let index: Int
    @Environment(\.isLiveTextCompact) private var isCompact
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        let unit = WatchCase.unit
        let step = session.plan.steps.indices.contains(index) ? session.plan.steps[index] : nil
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 4) {
                Image(systemName: "arrow.right")
                    .watchFont(.text(.heavy), size: 9, role: .live)
                    .foregroundStyle(Tokens.Watch.inTarget.dimmed(isDimmed))
                MicroLabel("Up next", size: 9, colour: Tokens.Watch.inTarget.dimmed(isDimmed), role: .live)
            }
            Text(step == nil ? "End of workout" : session.stepTitle(index))
                .watchFont(.text(.bold), size: 21, role: .live)
                .foregroundStyle(Color.white.dimmed(isDimmed))
            if let step {
                HStack(alignment: .firstTextBaseline) {
                    Text(session.lengthText(of: step))
                        .watchFont(.number, size: 19, role: .live)
                        .foregroundStyle(Color.white.dimmed(isDimmed))
                    Spacer(minLength: 4)
                    Text(session.display.targetText(step.target) ?? "No target")
                        .watchFont(.text(.medium), size: 12.5, role: .live)
                        .foregroundStyle(Tokens.Watch.label.dimmed(isDimmed))
                }
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.6)
        .padding(.horizontal, 8 * unit)
        .padding(.vertical, (isCompact ? 3 : 5) * unit)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 9 * unit, style: .continuous).fill(Tokens.Watch.label.opacity(isDimmed ? 0 : 0.12)))
        .overlay(RoundedRectangle(cornerRadius: 9 * unit, style: .continuous).strokeBorder(Tokens.Watch.hairline, lineWidth: isDimmed ? 1 : 0))
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }
}

/// The steps after the next one. The table takes no value that changes each second.
private struct LaterSteps: View {
    let session: RunSession
    let first: Int
    @Environment(\.isLuminanceReduced) private var isDimmed

    private static let shares: [CGFloat] = [0.41, 0.23, 0.36]

    var body: some View {
        let steps = session.plan.steps
        let later = Array(steps.indices.dropFirst(first))
        let measures = Set(later.compactMap { steps[$0].target.measure })
        let measure = measures.count == 1 ? measures.first : nil
        let inset = 8 * WatchCase.unit
        VStack(spacing: 0) {
            ShareRow(shares: Self.shares) {
                TableHead("Step", alignment: .leading)
                TableHead(lengthName(later.map { steps[$0].end }))
                TableHead("Target", unit: measure.map(targetUnit))
            }
            .padding(.horizontal, inset)
            .accessibilityHidden(true)
            Hairline()
            TableRows(height: 24, opensAtEnd: false, last: first) {
                ForEach(later, id: \.self) { index in
                    let step = steps[index]
                    ShareRow(shares: Self.shares) {
                        HStack(spacing: 4) {
                            RoundedRectangle(cornerRadius: 1.5)
                                .fill(stepKindColour(step.kind).dimmed(isDimmed))
                                .frame(width: 3, height: 13 * WatchCase.unit)
                            TableText(session.stepTitle(index), size: 12, weight: .semibold)
                        }
                        .cell(.leading)
                        TableText(session.lengthText(of: step), size: 13, weight: .semibold).cell()
                        TableText(target(step, sharesUnit: measure != nil), size: 11, weight: .medium, colour: Tokens.Watch.label).cell()
                    }
                    .padding(.horizontal, inset)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(session.stepTitle(index))
                    .accessibilityValue("\(session.lengthText(of: step)), \(session.display.targetText(step.target) ?? "no target")")
                }
            }
        }
    }

    private func lengthName(_ ends: [PreparedStepEnd]) -> String {
        let isTime = ends.map { if case .distance = $0 { false } else { true } }
        return isTime.allSatisfy { $0 } ? "Time" : isTime.contains(true) ? "Length" : "Dist"
    }

    private func targetUnit(_ measure: StepMeasure) -> String {
        measure == .power ? session.display.shortPowerUnit : session.display.unitText(of: measure)
    }

    /// The target, with its unit when the head of the table has none. The easy steps of the boards have the word `Easy`.
    private func target(_ step: PreparedStep, sharesUnit: Bool) -> String {
        let text = sharesUnit ? session.display.targetRange(step.target) : session.display.targetText(step.target)
        return text ?? (step.kind == .work ? "Open" : "Easy")
    }
}

// MARK: - Rep laps

/// The averages of each rep with its place against the target, and the spread over the finished reps.
/// The Paper board is A3-02, screen 2.
private struct RepLapsView: View {
    let session: RunSession

    /// The rep, its first measure with the lane, the second measure and the mark.
    static let shares: [CGFloat] = [0.28, 0.2, 0.18, 0.23, 0.11]

    var body: some View {
        let reps = session.reps
        RunPage(session: session, title: "Reps", detail: reps.sharedTarget.flatMap(session.display.targetText)) {
            VStack(spacing: 0) {
                ShareRow(shares: [Self.shares[0], Self.shares[1] + Self.shares[2], Self.shares[3], Self.shares[4]]) {
                    TableHead("Rep", alignment: .leading).padding(.leading, 6 * WatchCase.unit)
                    TableHead(averageName(reps.measures[0]), unit: session.display.unitText(of: reps.measures[0]), alignment: .leading)
                    TableHead("", unit: session.display.unitText(of: reps.measures[1]))
                    Color.clear.frame(height: 1)
                }
                .accessibilityHidden(true)
                Hairline()
                if let live = liveNumber(reps) {
                    table(reps, last: live, live: live)
                } else if let last = reps.rows.last {
                    table(reps, last: last.number, live: nil)
                } else {
                    MicroLabel("No reps yet", size: 11, role: .live)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        } footer: {
            if reps.sharedTarget != nil {
                SpreadRow(reps: reps, display: session.display)
            }
        }
    }

    private func table(_ reps: RepTable, last: Int, live: Int?) -> some View {
        TableRows(height: 29, opensAtEnd: true, last: last) {
            ForEach(reps.rows, id: \.number) { row in
                RepRow(number: row.number, summary: row.summary, measures: reps.measures, display: session.display, isLive: false)
                    .equatable()
            }
            if let live {
                LiveRepRow(session: session, number: live)
            }
        }
    }

    private func averageName(_ measure: StepMeasure) -> String {
        switch measure {
        case .power: return "Avg power"
        case .heartRate: return "Avg HR"
        case .pace: return "Avg pace"
        }
    }

    private func liveNumber(_ reps: RepTable) -> Int? {
        session.recorder.state.activeStepIndex.flatMap(reps.number(ofStep:))
    }
}

/// The row of the open rep. It is the only row of the table that reads the clock.
private struct LiveRepRow: View {
    let session: RunSession
    let number: Int

    var body: some View {
        if let summary = session.recorder.openStepSummary {
            RepRow(number: number, summary: summary, measures: session.reps.measures, display: session.display, isLive: true)
        }
    }
}

private struct RepRow: View, Equatable {
    let number: Int
    let summary: WatchStepSummary
    let measures: [StepMeasure]
    let display: WatchDisplay
    let isLive: Bool
    @Environment(\.isLuminanceReduced) private var isDimmed

    nonisolated static func == (a: RepRow, b: RepRow) -> Bool {
        a.number == b.number && a.isLive == b.isLive && a.summary == b.summary && a.measures == b.measures && a.display == b.display
    }

    private func average(_ measure: StepMeasure) -> Double? {
        isLive ? summary.liveAverage(of: measure) : summary.average(of: measure)
    }

    private var zone: TargetZoneStatus { isLive ? .none : summary.zone }

    var body: some View {
        ShareRow(shares: RepLapsView.shares) {
            MicroLabel("Rep \(number)", size: 10.5, colour: (isLive ? Tokens.Watch.inTarget : Tokens.Watch.label).dimmed(isDimmed), role: .live)
                .padding(.horizontal, 6 * WatchCase.unit)
                .cell(.leading)
            TableText(display.text(average(measures[0]), of: measures[0]), size: 17).cell(.leading)
            TargetLane(position: summary.target.lanePosition(of: summary.target.measure.flatMap(average)))
                .frame(height: 9 * WatchCase.unit)
                .opacity(summary.target.measure == nil ? 0 : 1)
                .cell()
            TableText(display.text(average(measures[1]), of: measures[1]), size: 14).cell()
            ZoneMark(zone: zone).cell().padding(.trailing, 5 * WatchCase.unit)
        }
        .liveRow(isLive)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(isLive ? "Rep \(number), live" : "Rep \(number)")
        .accessibilityValue(spoken)
    }

    private var spoken: String {
        let values = measures.map { display.spoken(average($0), of: $0) }
        let word: String?
        switch summary.target.zone(of: summary.target.measure.flatMap(average)) {
        case .under: word = "under target"
        case .inTarget: word = "in target"
        case .over: word = "over target"
        case .none: word = nil
        }
        return (values + [word].compactMap(\.self)).joined(separator: ", ")
    }
}

/// The largest difference between two finished reps, for the two measures of the table.
private struct SpreadRow: View {
    let reps: RepTable
    let display: WatchDisplay

    var body: some View {
        VStack(spacing: 3) {
            Hairline()
            ShareRow(shares: [0.5, 0.5]) {
                cell(reps.measures[0])
                cell(reps.measures[1]).columnDivider()
            }
        }
    }

    private func cell(_ measure: StepMeasure) -> some View {
        let spread = display.spread(of: reps.rows.map { $0.summary.average(of: measure) }, measure: measure)
        return MetricCell(
            label: "\(name(measure)) spread", value: spread.map(String.init) ?? "--",
            unit: measure == .pace ? "s" : display.unitText(of: measure), size: 16, labelSize: 9, role: .live
        )
    }

    private func name(_ measure: StepMeasure) -> String {
        switch measure {
        case .power: return "Power"
        case .heartRate: return "HR"
        case .pace: return "Pace"
        }
    }
}

/// The mark of a finished rep: a check in the target, and an arrow over or under it.
private struct ZoneMark: View {
    let zone: TargetZoneStatus
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        if let symbol {
            Image(systemName: symbol)
                .watchFont(.text(.heavy), size: 10, role: .live)
                .foregroundStyle(zoneColour(zone).dimmed(isDimmed))
        } else {
            Color.clear.frame(width: 1, height: 1)
        }
    }

    private var symbol: String? {
        switch zone {
        case .under: return "arrow.down"
        case .inTarget: return "checkmark"
        case .over: return "arrow.up"
        case .none: return nil
        }
    }
}

// MARK: - Splits

/// The kilometers or miles of a run without a goal, with the average pace and the distance over them.
/// The Paper board is A3-06, screen 1.
private struct SplitsView: View {
    let session: RunSession
    @Environment(\.isLuminanceReduced) private var isDimmed

    static let shares: [CGFloat] = [0.32, 0.26, 0.21, 0.21]

    var body: some View {
        let display = session.display
        RunPage(session: session, title: "\(display.unit.symbol) splits") {
            VStack(spacing: 0) {
                TableTotal(
                    label: "Avg", value: display.paceText(session.averagePace), unit: display.unit.paceSymbol, colour: Tokens.Watch.inTarget,
                    side: display.distanceText(session.distance), sideUnit: display.unit.symbol
                )
                .accessibilityElement(children: .combine)
                ShareRow(shares: Self.shares) {
                    TableHead(display.unit.symbol, alignment: .leading).padding(.leading, 6 * WatchCase.unit)
                    TableHead("Pace", alignment: .leading)
                    TableHead("Power", unit: display.shortPowerUnit)
                    TableHead("\u{2665} HR").padding(.trailing, 6 * WatchCase.unit)
                }
                .accessibilityHidden(true)
                Hairline()
                TableRows(height: 29, opensAtEnd: true, last: session.splits.count + 1) {
                    ForEach(session.splits, id: \.number) { split in
                        SplitRow(
                            number: split.number, pace: split.paceSecPerKm(unit: display.unit), power: split.averagePowerW,
                            heartRate: split.averageHeartRateBpm, display: display, isLive: false
                        )
                        .equatable()
                    }
                    LiveSplitRow(session: session)
                }
            }
        } footer: {
            EmptyView()
        }
    }
}

/// The row of the open kilometer or mile. It is the only row of the table that reads the clock.
private struct LiveSplitRow: View {
    let session: RunSession

    var body: some View {
        let split = session.splitter.openSplit
        SplitRow(
            number: split?.number ?? 1, pace: split?.paceSecPerKm, power: split?.averagePowerW, heartRate: split?.averageHeartRateBpm,
            display: session.display, isLive: true
        )
    }
}

private struct SplitRow: View, Equatable {
    let number: Int
    let pace: Double?
    let power: Double?
    let heartRate: Double?
    let display: WatchDisplay
    let isLive: Bool
    @Environment(\.isLuminanceReduced) private var isDimmed

    nonisolated static func == (a: SplitRow, b: SplitRow) -> Bool {
        a.number == b.number && a.isLive == b.isLive && a.pace == b.pace && a.power == b.power && a.heartRate == b.heartRate
            && a.display == b.display
    }

    var body: some View {
        ShareRow(shares: SplitsView.shares) {
            MicroLabel(
                isLive ? "\(number) live" : "\(number)", size: 10.5,
                colour: (isLive ? Tokens.Watch.inTarget : Tokens.Watch.label).dimmed(isDimmed), role: .live
            )
            .padding(.horizontal, 6 * WatchCase.unit)
            .cell(.leading)
            TableText(display.paceText(pace), size: 18, colour: isLive ? Tokens.Watch.label : .white).cell(.leading)
            TableText(display.powerText(power), size: 13).cell()
            TableText(WatchNumber.text(heartRate), size: 13, colour: Tokens.Watch.label).cell().padding(.trailing, 6 * WatchCase.unit)
        }
        .liveRow(isLive)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(display.splitName(number, isLive: isLive))
        .accessibilityValue(
            [display.spoken(pace, of: .pace), display.spoken(power, of: .power), display.spoken(heartRate, of: .heartRate)]
                .joined(separator: ", ")
        )
    }
}

/// The finish time of a race with its gap, each kilometer or mile against the goal pace, and the times at 5, 10 and 15 km.
/// The Paper board is A3-05, screen 2.
private struct RaceSplitsView: View {
    let session: RunSession
    @Environment(\.isLuminanceReduced) private var isDimmed

    static let shares: [CGFloat] = [0.35, 0.3, 0.35]

    var body: some View {
        let projection = session.projection
        let colour = projection?.standing?.colour ?? .white
        RunPage(
            session: session, title: "Splits",
            detail: session.race?.goalPaceSecPerKm.map { "\(session.display.paceText($0)) goal" }
        ) {
            VStack(spacing: 0) {
                TableTotal(
                    label: "ETA", value: session.finishText, colour: colour, side: projection?.gapText ?? "", sideColour: colour
                )
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Projected finish")
                .accessibilityValue(projection?.spoken ?? "")
                Hairline()
                TableRows(height: 26, opensAtEnd: true, last: session.splits.count + 1) {
                    ForEach(session.splits, id: \.number) { split in
                        RaceSplitRow(
                            number: split.number, seconds: split.durationSec, gap: session.race?.splitGap(split, unit: session.display.unit),
                            display: session.display, isLive: false
                        )
                        .equatable()
                    }
                    LiveRaceSplitRow(session: session)
                }
            }
        } footer: {
            checkpoints
        }
    }

    private var checkpoints: some View {
        VStack(spacing: 3) {
            Hairline()
            ShareRow(shares: [0.29, 0.33, 0.38]) {
                ForEach(session.checkpoints, id: \.distanceM) { checkpoint in
                    let text = checkpoint.sec.map(WatchFormat.clock) ?? "--:--"
                    VStack(alignment: .trailing, spacing: 0) {
                        MicroLabel(checkpoint.name, size: 9, colour: Tokens.Watch.label.dimmed(isDimmed), role: .live)
                        TableText(
                            checkpoint.isEstimate && checkpoint.sec != nil ? "~\(text)" : text, size: 13,
                            colour: checkpoint.isEstimate ? Tokens.Watch.label : .white
                        )
                    }
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(WatchNumber.text(checkpoint.distanceM / 1000)) kilometers")
                    .accessibilityValue(checkpoint.sec == nil ? "Not known yet" : checkpoint.isEstimate ? "about \(text)" : text)
                }
            }
        }
    }
}

/// The row of the open kilometer or mile of a race: its time at the pace up to now.
private struct LiveRaceSplitRow: View {
    let session: RunSession

    var body: some View {
        let split = session.splitter.openSplit
        let seconds = split?.paceSecPerKm.map { $0 * session.display.unit.meters / 1000 }
        let gap = seconds.flatMap {
            session.race?.splitGap(DistanceSplit(number: 0, durationSec: $0, averagePowerW: nil), unit: session.display.unit)
        }
        RaceSplitRow(number: split?.number ?? 1, seconds: seconds, gap: gap, display: session.display, isLive: true)
    }
}

private struct RaceSplitRow: View, Equatable {
    let number: Int
    let seconds: Double?
    /// The seconds against the goal pace, or `nil` without a goal.
    let gap: Int?
    let display: WatchDisplay
    let isLive: Bool
    @Environment(\.isLuminanceReduced) private var isDimmed

    nonisolated static func == (a: RaceSplitRow, b: RaceSplitRow) -> Bool {
        a.number == b.number && a.isLive == b.isLive && a.seconds == b.seconds && a.gap == b.gap && a.display == b.display
    }

    var body: some View {
        ShareRow(shares: RaceSplitsView.shares) {
            VStack(alignment: .leading, spacing: 0) {
                MicroLabel("\(display.unit.symbol) \(number)", size: isLive ? 9.5 : 10.5, colour: nameColour, role: .live)
                if isLive { MicroLabel("Live", size: 9.5, colour: nameColour, role: .live) }
            }
            .padding(.leading, 6 * WatchCase.unit)
            .cell(.leading)
            TableText(seconds.map { WatchFormat.clock($0.rounded()) } ?? "--:--", size: 17, colour: isLive ? Tokens.Watch.label : .white)
                .cell(.leading)
            TableText(gap.map(WatchFormat.signedSeconds) ?? "", size: 13, colour: gapColour).cell().padding(.trailing, 6 * WatchCase.unit)
        }
        .liveRow(isLive)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(display.splitName(number, isLive: isLive))
        .accessibilityValue(spoken)
    }

    private var nameColour: Color { (isLive ? Tokens.Watch.inTarget : Tokens.Watch.label).dimmed(isDimmed) }

    /// Sage on the goal pace or faster, amber when slower, as the gap of the finish time.
    private var gapColour: Color { (gap ?? 0) > 0 ? Tokens.Watch.under : Tokens.Watch.inTarget }

    private var spoken: String {
        guard let seconds else { return "Not known yet" }
        let time = WatchFormat.clock(seconds.rounded())
        guard let gap else { return time }
        return gap == 0 ? "\(time), on goal pace" : "\(time), \(abs(gap)) seconds \(gap < 0 ? "faster" : "slower") than goal pace"
    }
}

// MARK: - Marker snap

/// The result of a course marker for 2 seconds: the split of its kilometer or mile as the main number, the new finish
/// time with its gap, and the measured distance next to the distance of the marker. A touch closes it.
/// The Paper board is A3-05, screen 3.
struct MarkerSnapView: View {
    let session: RunSession
    let snap: RunSession.MarkerSnap
    @Environment(\.isLuminanceReduced) private var isDimmed

    private var display: WatchDisplay { session.display }

    var body: some View {
        ClockRowScreen {
            MicroLabel("Marker snap", size: 11, colour: Tokens.Watch.label.dimmed(isDimmed), role: .live)
        } content: {
            VStack(spacing: 0) {
                RunStrip(session: session)
                Spacer(minLength: 0)
                Text("\(snap.marker) \(display.unit.symbol.uppercased())")
                    .watchFont(.hero, size: 25, role: .live)
                    .foregroundStyle(Color.white.dimmed(isDimmed))
                Text(snap.split.map { WatchFormat.clock($0.durationSec.rounded()) } ?? "--:--")
                    .watchFont(.hero, size: 70)
                    .foregroundStyle(splitColour.dimmed(isDimmed))
                    .padding(.vertical, -8)
                if let standing = snap.projection.standing {
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        if let gap = snap.projection.gapText {
                            Text(gap).watchFont(.number, size: 20, role: .live).foregroundStyle(standing.colour.dimmed(isDimmed))
                        }
                        MicroLabel(standing.word, size: 10, colour: Tokens.Watch.label.dimmed(isDimmed), role: .live)
                    }
                }
                Spacer(minLength: 0)
                Hairline()
                ShareRow(shares: [0.36, 0.31, 0.33]) {
                    MetricCell(
                        label: "ETA", value: snap.projection.etaSec.map(WatchFormat.clock) ?? "--:--", unit: nil, size: 15, labelSize: 9, role: .live
                    )
                    MetricCell(
                        label: session.measuresWithPod ? "Pod" : "GPS", labelUnit: display.unit.symbol, value: display.distanceText(snap.measuredM),
                        unit: nil, size: 15, labelSize: 9, colour: Tokens.Watch.label, role: .live
                    )
                    .columnDivider()
                    MetricCell(
                        label: "Marker", labelUnit: display.unit.symbol, value: display.distanceText(snap.markerM), unit: nil, size: 15,
                        labelSize: 9, role: .live
                    )
                    .columnDivider()
                }
                .padding(.top, 4)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .environment(\.liveTextLimit, 1)
        }
        .overlay(alignment: WatchCase.actionButton == .trailing ? .trailing : .leading) {
            if WatchCase.actionButton != nil {
                Capsule().fill(Tokens.Watch.action.dimmed(isDimmed)).frame(width: 3, height: 52).padding(.horizontal, 3).ignoresSafeArea()
            }
        }
        .contentShape(Rectangle())
        .onTapGesture { session.closeMarkerFlash() }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }

    /// The colour of the split against the goal pace. Without a goal it is white.
    private var splitColour: Color {
        guard let split = snap.split, let gap = session.race?.splitGap(split, unit: display.unit) else { return .white }
        return gap > 0 ? Tokens.Watch.under : Tokens.Watch.inTarget
    }
}

// MARK: - Tables

/// The rows of a table with one height, in a list that a finger drags.
///
/// The list shows only whole rows. A list that `opensAtEnd` starts at the live row, and returns to it when `last`, the
/// number of that row, changes.
///
/// A scroll view that scrolls by itself takes the Digital Crown from ``CrownPages``, also without the focus, and the
/// runner then cannot leave the page. So the scroll of the system is off, and a drag moves the list.
private struct TableRows<Rows: View>: View {
    /// The height of a row on the reference screen at the default text size.
    let height: CGFloat
    let opensAtEnd: Bool
    let last: Int
    @ViewBuilder let rows: () -> Rows
    @ScaledMetric(relativeTo: .title3) private var scale = 1.0
    @Environment(\.liveTextLimit) private var limit
    @State private var position = ScrollPosition()
    @State private var extent = ScrollExtent(offset: 0, end: 0)
    @State private var drag: TableDrag?

    var body: some View {
        let row = (height * WatchCase.unit * min(max(scale, 1), max(limit, 1))).rounded()
        GeometryReader { geometry in
            let count = max((geometry.size.height / row).rounded(.down), 1)
            ScrollView {
                LazyVStack(spacing: 0) {
                    Group(subviews: rows()) { subviews in
                        ForEach(subviews) { subview in
                            subview
                                .frame(height: row)
                                .overlay(alignment: .bottom) { Hairline() }
                        }
                    }
                }
            }
            .scrollDisabled(true)
            .scrollIndicators(.hidden)
            .scrollPosition($position)
            .defaultScrollAnchor(opensAtEnd ? .bottom : .top, for: .initialOffset)
            // The card of a lap makes the list shorter, and the live row stays in view.
            .defaultScrollAnchor(opensAtEnd ? .bottom : .top, for: .sizeChanges)
            .defaultScrollAnchor(.top, for: .alignment)
            .onScrollGeometryChange(for: ScrollExtent.self) { geometry in
                ScrollExtent(offset: geometry.contentOffset.y, end: max(geometry.contentSize.height - geometry.containerSize.height, 0))
            } action: { _, extent in
                self.extent = extent
            }
            .onChange(of: last) { position.scrollTo(edge: opensAtEnd ? .bottom : .top) }
            .frame(height: count * row)
            // A scroll view at the edge of the screen draws past its frame.
            .clipped()
            .contentShape(Rectangle())
            .simultaneousGesture(dragging(row: row))
        }
        .frame(minHeight: row, idealHeight: row, maxHeight: .infinity)
    }

    /// The drag starts later than the swipe between the pages of the run. With a shorter distance it takes that swipe,
    /// and the runner cannot reach the controls from a table.
    private func dragging(row: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 24)
            .onChanged { value in
                let current = drag ?? TableDrag(value.translation, offset: extent.offset)
                drag = current
                guard case let .list(start) = current else { return }
                position.scrollTo(y: extent.clamped(start - value.translation.height))
            }
            .onEnded { value in
                // A fast swipe can end without a change before it.
                let current = drag ?? TableDrag(value.translation, offset: extent.offset)
                drag = nil
                guard case let .list(start) = current else { return }
                let target = ((start - value.predictedEndTranslation.height) / row).rounded() * row
                withAnimation(.easeOut(duration: 0.25)) { position.scrollTo(y: extent.clamped(target)) }
            }
    }
}

/// The place of a list and its last place.
private struct ScrollExtent: Equatable {
    let offset: CGFloat
    let end: CGFloat

    func clamped(_ y: CGFloat) -> CGFloat { min(max(y, 0), end) }
}

/// What a drag on a table moves. The first direction of the finger decides it.
private enum TableDrag {
    /// The list, with the offset that the start of the drag stands for.
    case list(from: CGFloat)
    /// The sideways swipe between the pages of the run.
    case page

    init(_ translation: CGSize, offset: CGFloat) {
        // The list has not moved yet, so it takes the distance up to now and does not jump.
        self = abs(translation.height) > abs(translation.width) ? .list(from: offset + translation.height) : .page
    }
}

/// The main number over a table, with its label before it and a second number at the end of the row.
///
/// The row takes the first size that fits, so no digit drops.
private struct TableTotal: View {
    let label: String
    let value: String
    var unit = ""
    let colour: Color
    let side: String
    var sideUnit = ""
    var sideColour = Color.white
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        ViewThatFits(in: .horizontal) {
            ForEach([(30.0, 16.0), (27, 15), (24, 14), (21, 13), (18, 12)], id: \.0) { main, second in
                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    MicroLabel(label, size: 9, colour: Tokens.Watch.label.dimmed(isDimmed), role: .live)
                    number(value, size: main, face: .hero, colour: colour)
                    small(unit)
                    Spacer(minLength: 6)
                    number(side, size: second, face: .number, colour: sideColour)
                    small(sideUnit)
                }
                .lineLimit(1)
            }
        }
    }

    private func number(_ text: String, size: CGFloat, face: WatchFace, colour: Color) -> some View {
        Text(text)
            .watchFont(face, size: size, role: .live)
            .foregroundStyle(colour.dimmed(isDimmed))
            .contentTransition(.identity)
    }

    @ViewBuilder private func small(_ text: String) -> some View {
        if !text.isEmpty {
            Text(text)
                .watchFont(.text(.medium), size: 10, role: .live)
                .foregroundStyle(Tokens.Watch.label.dimmed(isDimmed))
        }
    }
}

/// The head of a column with the unit of its numbers in a dimmer colour.
private struct TableHead: View {
    let text: String
    let unit: String?
    let alignment: Alignment
    @Environment(\.isLuminanceReduced) private var isDimmed

    init(_ text: String, unit: String? = nil, alignment: Alignment = .trailing) {
        self.text = text
        self.unit = unit
        self.alignment = alignment
    }

    var body: some View {
        HStack(spacing: 3) {
            if !text.isEmpty { MicroLabel(text, size: 8.5, colour: Tokens.Watch.label.dimmed(isDimmed), role: .live) }
            if let unit { MicroLabel(unit, size: 8.5, colour: Tokens.Watch.label.opacity(0.6).dimmed(isDimmed), role: .live) }
        }
        .frame(maxWidth: .infinity, alignment: alignment)
        .padding(.vertical, 1)
    }
}

/// One value of a table.
private struct TableText: View {
    let text: String
    let size: CGFloat
    let weight: Font.Weight
    let colour: Color
    @Environment(\.isLuminanceReduced) private var isDimmed

    init(_ text: String, size: CGFloat, weight: Font.Weight = .bold, colour: Color = .white) {
        self.text = text
        self.size = size
        self.weight = weight
        self.colour = colour
    }

    var body: some View {
        Text(text)
            .watchFont(.text(weight), size: size, role: .live)
            .foregroundStyle(colour.dimmed(isDimmed))
            .contentTransition(.identity)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
    }
}

private struct Hairline: View {
    var body: some View {
        Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
    }
}

private extension View {
    /// Fills a column of a ``ShareRow``, with the value at one edge of it.
    func cell(_ alignment: Alignment = .trailing) -> some View {
        frame(maxWidth: .infinity, maxHeight: .infinity, alignment: alignment)
    }

    /// The sage ground of the row that still changes. The always-on screen shows an outline.
    func liveRow(_ isLive: Bool) -> some View {
        modifier(LiveRowGround(isLive: isLive))
    }
}

private struct LiveRowGround: ViewModifier {
    let isLive: Bool
    @Environment(\.isLuminanceReduced) private var isDimmed

    func body(content: Content) -> some View {
        content.background {
            if isLive {
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(Tokens.Watch.inTarget.opacity(isDimmed ? 0.07 : 0.14))
            }
        }
    }
}

// MARK: - Texts

extension RunSession {
    /// The title of the active step or of the open lap, or the name of a run without steps.
    var activeTitle: String {
        if let lap = recorder.openLap { return "Lap \(lap.number)" }
        guard let index = recorder.state.activeStepIndex else { return plan.kind == .free ? "Open run" : plan.name }
        return stepTitle(index)
    }

    /// The title of a step or a lap that ended.
    func stepTitle(of summary: WatchStepSummary) -> String {
        plan.steps.isEmpty ? summary.name : stepTitle(summary.stepIndex)
    }

    /// The share of the active step that is done, from 0 to 1, or `nil` for a step that ends on a button.
    var stepProgress: Double? {
        guard let step = activeStep else { return nil }
        switch step.end {
        case let .time(seconds):
            guard seconds > 0 else { return nil }
            return min(max((elapsed - recorder.state.stepStartElapsedSec) / seconds, 0), 1)
        case let .distance(meters):
            guard meters > 0 else { return nil }
            return min(max((distance - recorder.state.stepStartDistanceM) / meters, 0), 1)
        case .button:
            return nil
        }
    }

    /// The time or the distance left in the step, or the time of an open step or lap. The label holds the unit of a distance.
    var stepRemaining: (value: String, label: String) {
        switch recorder.state.remaining {
        case let .seconds(value): return (WatchFormat.countdown(value), "Left")
        case let .meters(value):
            let left = display.stepDistance(value)
            return (left.value, "\(left.unit) left")
        case .open: return (WatchFormat.clock(elapsed - recorder.state.stepStartElapsedSec), "Lap")
        case nil:
            let lap = recorder.openLap
            return (WatchFormat.clock(elapsed - Double(lap?.startedAtSec ?? 0)), lap == nil ? "Time" : "Lap")
        }
    }

    /// The average pace of the run in seconds per kilometer, or `nil` in the first 10 meters.
    var averagePace: Double? {
        distance >= 10 ? RunFormat.averagePace(meters: distance, seconds: elapsed, meanSpeedMps: nil) : nil
    }

    /// The target alert of the last seconds with the live value.
    var targetAlertText: TargetAlertText? {
        targetAlert.map {
            TargetAlertText(zone: $0, value: "\(display.text(liveValue(of: mainMeasure), of: mainMeasure)) \(display.unitText(of: mainMeasure))")
        }
    }

    /// The finish time of a race, or `--:--` before the projection.
    var finishText: String { projection?.etaSec.map(WatchFormat.clock) ?? "--:--" }

    /// The times at 5, 10 and 15 km of a race.
    var checkpoints: [RaceCheckpoint] {
        RaceCheckpoint.all(passed: splitter.checkpointSec, elapsedSec: elapsed, distanceM: courseDistance)
    }
}

extension RouteNews {
    @MainActor
    init(session: RunSession) {
        self.init(alert: session.targetAlertText, hasNoBackup: session.isUnprotected, battery: session.battery)
    }
}

extension DistanceSplit {
    /// The pace of a whole split of `unit` in seconds per kilometer.
    func paceSecPerKm(unit: DistanceUnitChoice) -> Double { durationSec / unit.meters * 1000 }
}

extension RaceProjection.Standing {
    var word: String {
        switch self {
        case .ahead: return "Ahead"
        case .onGoal: return "On goal"
        case .behind: return "Behind"
        }
    }

    var colour: Color {
        switch self {
        case .ahead, .onGoal: return Tokens.Watch.inTarget
        case .behind: return Tokens.Watch.under
        }
    }
}

extension RaceProjection {
    /// The gap of the finish time to the goal, or `nil` without a goal and for a finish on the goal.
    var gapText: String? {
        guard let deltaSec, standing != .onGoal else { return nil }
        return WatchFormat.signedClock(deltaSec)
    }

    /// The finish time and its gap for VoiceOver, such as `1:24:42, 0:18 ahead`.
    var spoken: String {
        guard let etaSec else { return "Not known yet" }
        let finish = WatchFormat.clock(etaSec)
        guard let deltaSec, let standing else { return finish }
        let word = standing.word.lowercased()
        return standing == .onGoal ? "\(finish), \(word)" : "\(finish), \(WatchFormat.clock(abs(deltaSec))) \(word)"
    }
}

extension WatchDisplay {
    /// The unit of a measure for VoiceOver.
    func spokenUnit(of measure: StepMeasure) -> String {
        switch measure {
        case .power: return cpWatts == nil ? "watts" : "percent of critical power"
        case .heartRate: return "beats per minute"
        case .pace: return unit == .km ? "per kilometer" : "per mile"
        }
    }

    /// A value with its unit for VoiceOver, or that it is not known.
    func spoken(_ value: Double?, of measure: StepMeasure) -> String {
        guard value != nil else {
            switch measure {
            case .power: return "no power"
            case .heartRate: return "no heart rate"
            case .pace: return "no pace yet"
            }
        }
        return "\(text(value, of: measure)) \(spokenUnit(of: measure))"
    }

    /// The name of a split for VoiceOver, such as `Kilometer 8`.
    func splitName(_ number: Int, isLive: Bool) -> String {
        "\(unit == .km ? "Kilometer" : "Mile") \(number)\(isLive ? ", live" : "")"
    }
}
