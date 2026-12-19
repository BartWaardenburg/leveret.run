import LeveretCore
import SwiftUI

/// The screens of one run: the armed pre-run screen, the live screens with the controls page,
/// the paused screen with the hold-to-discard confirmation, and the summary after the finish.
struct ActiveRunView: View {
    let session: RunSession
    let close: () -> Void
    /// The page of the live screens: 0 is the controls page, 1 is the live screen.
    @State private var page = 1
    @State private var confirmDiscard = false

    var body: some View {
        ZStack {
            Tokens.Watch.ground.ignoresSafeArea()
            switch session.phase {
            case .ready:
                ReadyView(session: session)
                    .task { await session.arm() }
            case .starting, .ending:
                ProgressView().tint(Tokens.Watch.inTarget)
            case .running:
                TabView(selection: $page) {
                    ControlsPage(session: session) { page = 1 }
                        .tag(0)
                    Group {
                        if session.race != nil {
                            RaceLiveView(session: session)
                        } else {
                            LiveRunView(session: session)
                        }
                    }
                    .overlay(alignment: .bottom) {
                        if session.battery.offersSaveNow {
                            SaveNowPill(battery: session.battery) {
                                Task { await session.end() }
                            }
                        }
                    }
                    .tag(1)
                }
                .tabViewStyle(.page)
            case .paused:
                if confirmDiscard {
                    HoldToDiscardView(session: session) { confirmDiscard = false }
                } else {
                    PausedView(session: session) { confirmDiscard = true }
                }
            case let .ended(queued, healthSaved):
                RunSavedView(session: session, queued: queued, healthSaved: healthSaved, close: close)
            case .closed:
                Color.clear.onAppear(perform: close)
            case let .failed(message):
                RunFailedView(session: session, message: message, close: close)
            }
        }
        .onChange(of: session.phase) { _, phase in
            if phase == .running {
                page = 1
                confirmDiscard = false
            }
        }
    }
}

// MARK: - Pre-run

/// The armed pre-run screen: the workout, three equal sensor checks, the auto-pause and Water Lock
/// summary, the orange instant start, and a start without all checks.
private struct ReadyView: View {
    let session: RunSession

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 10) {
                    MicroLabel("Armed", size: 13)
                    MicroLabel(
                        session.allLocked ? "Ready" : "Searching",
                        size: 13,
                        colour: session.allLocked ? Tokens.Watch.inTarget : Tokens.Watch.under
                    )
                }
                HStack(alignment: .firstTextBaseline) {
                    Text(session.plan.name)
                        .font(.system(size: 20, weight: .bold))
                        .foregroundStyle(.white)
                        .lineLimit(2)
                        .minimumScaleFactor(0.7)
                    Spacer(minLength: 4)
                    if let seconds = session.plan.plannedSeconds {
                        Text("\(Int((seconds / 60).rounded()))m")
                            .font(Tokens.Font.watchNumber(size: 17))
                            .foregroundStyle(Tokens.Watch.label)
                    }
                }
                if !session.plan.steps.isEmpty {
                    WorkoutStrip(plan: session.plan, activeIndex: nil, progress: nil)
                        .frame(height: 7)
                }
                if let race = session.race {
                    Text(raceLine(race))
                        .font(Tokens.Font.watchNumber(size: 14))
                        .foregroundStyle(Tokens.Watch.label)
                }
                HStack(spacing: 6) {
                    SensorPill(name: "Pod", check: session.podCheck)
                    SensorPill(name: "GPS", check: session.gpsCheck)
                    SensorPill(name: "HR", check: session.heartRateCheck)
                }
                Text(session.plannedPowerSource.lockLine(smoothing: session.settings.powerSmoothing))
                    .font(.system(size: 14, weight: .semibold).monospacedDigit())
                    .foregroundStyle(session.plannedPowerSource == .pod ? Tokens.Watch.inTarget : Tokens.Watch.label)
                    .frame(maxWidth: .infinity, alignment: .leading)
                HStack(spacing: 10) {
                    MicroLabel("Auto-pause \(session.autoPauseEnabled ? "on" : "off")", size: 11)
                    MicroLabel("Water lock \(session.settings.waterLockAtStart ? "on" : "off")", size: 11)
                }
                .frame(maxWidth: .infinity)
                if let lowPower = session.battery.lowPowerText {
                    Text(lowPower)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Tokens.Watch.under)
                        .frame(maxWidth: .infinity)
                }
                Button {
                    Task { await session.start() }
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "arrow.left")
                            .font(.system(size: 18, weight: .bold))
                        VStack(alignment: .leading, spacing: 0) {
                            MicroLabel("Tap or Action button", size: 10, colour: .white)
                            Text("Instant Start")
                                .font(.system(size: 19, weight: .heavy))
                        }
                        Spacer(minLength: 0)
                    }
                }
                .buttonStyle(WatchButtonStyle(.action))
                .disabled(!session.allLocked)
                .opacity(session.allLocked ? 1 : 0.45)
                .accessibilityLabel("Instant start")
                if !session.allLocked {
                    Button {
                        Task { await session.start() }
                    } label: {
                        Text("Start anyway")
                    }
                    .buttonStyle(WatchButtonStyle(.outline))
                }
                Button("Cancel") { session.cancel() }
                    .buttonStyle(WatchButtonStyle(.secondary))
                    .padding(.top, 8)
            }
            .padding(.horizontal, 4)
        }
    }

    private func raceLine(_ race: RaceGoal) -> String {
        let goal = "Goal \(WatchFormat.clock(race.goalSec))"
        guard let cap = race.powerCapW else { return goal }
        return "\(goal), ≤\(Int(cap.rounded())) W"
    }
}

/// One of the three equal sensor checks: a check mark when the sensor is ready.
private struct SensorPill: View {
    let name: String
    let check: RunSession.SensorCheck

    var body: some View {
        HStack(spacing: 3) {
            Text(name.uppercased())
                .font(Tokens.Font.watchMicro(size: 13))
            Image(systemName: symbol)
                .font(.system(size: 11, weight: .heavy))
        }
        .foregroundStyle(colour)
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        .frame(maxWidth: .infinity, minHeight: 32)
        .background(Capsule().fill(check == .locked ? Tokens.Watch.inTarget.opacity(0.14) : Tokens.Watch.raised))
        .overlay(Capsule().strokeBorder(colour.opacity(0.6), lineWidth: 1))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(name)
        .accessibilityValue(valueLabel)
    }

    private var symbol: String {
        switch check {
        case .locked: return "checkmark"
        case .searching: return "ellipsis"
        case .unavailable: return "xmark"
        }
    }

    private var colour: Color {
        switch check {
        case .locked: return Tokens.Watch.inTarget
        case .searching: return Tokens.Watch.under
        case .unavailable: return Tokens.Watch.over
        }
    }

    private var valueLabel: String {
        switch check {
        case .locked: return "Ready"
        case .searching: return "Searching"
        case .unavailable: return "Not available"
        }
    }
}

// MARK: - Live

/// The live screen of a prepared run or a free run.
///
/// The top rows keep the active step live: its name, the strip, the power and the time left.
/// When a step ends, the card of that step covers only the lower rows for 4 seconds.
/// On the always-on screen every element keeps its coordinates: only the luminance changes.
private struct LiveRunView: View {
    let session: RunSession
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            MicroLabel(stepTitle, size: 13, colour: Tokens.Watch.label.dimmed(isDimmed))
                .padding(.trailing, 44)
            WorkoutStrip(plan: session.plan, activeIndex: session.recorder.state.activeStepIndex, progress: stepProgress)
                .frame(height: 7)
                .opacity(session.plan.steps.isEmpty ? 0 : 1)
            HStack(alignment: .firstTextBaseline, spacing: 2) {
                Text(WatchFormat.whole(session.livePower))
                    .font(Tokens.Font.watchHero(size: 62))
                    .foregroundStyle(zone == .none ? Color.white.dimmed(isDimmed) : zoneColour(zone).dimmed(isDimmed))
                    .contentTransition(.identity)
                Text("W")
                    .font(Tokens.Font.watchMicro(size: 16))
                    .foregroundStyle(Tokens.Watch.label.dimmed(isDimmed))
                Spacer(minLength: 2)
                VStack(alignment: .trailing, spacing: 0) {
                    Text(remainingText)
                        .font(Tokens.Font.watchNumber(size: 26))
                        .foregroundStyle(Color.white.dimmed(isDimmed))
                        .contentTransition(.identity)
                    MicroLabel(remainingLabel, size: 10, colour: Tokens.Watch.label.dimmed(isDimmed))
                }
            }
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .accessibilityElement(children: .combine)
            .accessibilityValue(zoneLabel)
            HStack(spacing: 6) {
                Text(statusText)
                    .font(.system(size: 13, weight: .semibold).monospacedDigit())
                    .foregroundStyle(statusColour.dimmed(isDimmed))
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                Spacer(minLength: 2)
                if let chip = session.battery.chipText {
                    BatteryChip(text: chip)
                } else if case let .power(minWatts, maxWatts)? = session.activeStep?.target {
                    TargetLane(minimum: minWatts, maximum: maxWatts, value: session.livePower)
                        .frame(width: 54, height: 8)
                }
            }
            .frame(height: 16)
            ZStack(alignment: .top) {
                LowerMetricRows(session: session)
                    .opacity(session.completedCard == nil ? 1 : 0)
                if let card = session.completedCard {
                    CompletedStepCard(summary: card, plan: session.plan)
                        .transition(isDimmed ? .identity : .opacity)
                }
            }
            .animation(isDimmed ? nil : .easeInOut(duration: 0.2), value: session.completedCard)
        }
        .padding(.horizontal, 6)
        .frame(maxHeight: .infinity, alignment: .top)
    }

    private var zone: TargetZoneStatus {
        session.activeStep?.target.powerZone(session.livePower) ?? .none
    }

    /// The name of the active step. A work step adds its place among the work steps, such as `Rep 2 / 5`.
    private var stepTitle: String {
        guard let index = session.recorder.state.activeStepIndex, let step = session.activeStep else {
            return session.plan.kind == .free ? "Free run" : session.plan.name
        }
        let work = session.plan.steps.indices.filter { session.plan.steps[$0].kind == .work }
        guard step.kind == .work, work.count > 1, let place = work.firstIndex(of: index) else {
            return step.name
        }
        return step.name.contains(where: \.isNumber) ? step.name : "Rep \(place + 1) / \(work.count)"
    }

    /// The share of the active step that is done, from 0 to 1, or `nil` for a step that ends on a button.
    private var stepProgress: Double? {
        guard let index = session.recorder.state.activeStepIndex, session.plan.steps.indices.contains(index) else {
            return nil
        }
        let state = session.recorder.state
        switch session.plan.steps[index].end {
        case let .time(seconds):
            guard seconds > 0 else { return nil }
            return min(max((session.elapsed - state.stepStartElapsedSec) / seconds, 0), 1)
        case let .distance(meters):
            guard meters > 0 else { return nil }
            return min(max((session.distance - state.stepStartDistanceM) / meters, 0), 1)
        case .button:
            return nil
        }
    }

    private var remainingText: String {
        switch session.recorder.state.remaining {
        case let .seconds(value): return WatchFormat.countdown(value)
        case let .meters(value): return "\(Int(value.rounded()))m"
        case .open: return WatchFormat.clock(session.elapsed - session.recorder.state.stepStartElapsedSec)
        case nil: return WatchFormat.clock(session.elapsed)
        }
    }

    private var remainingLabel: String {
        switch session.recorder.state.remaining {
        case .seconds, .meters: return "Left"
        case .open: return "Lap"
        case nil: return "Time"
        }
    }

    private var zoneLabel: String {
        switch zone {
        case .under: return "Under target"
        case .inTarget: return "In target"
        case .over: return "Over target"
        case .none: return ""
        }
    }

    /// The colour of the status line. A lost pod has no zone, so the line stays neutral.
    private var statusColour: Color {
        session.podGapSeconds == nil ? zoneColour(zone) : Tokens.Watch.label
    }

    /// The zone and the target of the active step, such as `✓ In 285-300 W`, or the gap of a lost pod.
    private var statusText: String {
        if let gap = session.podGapSeconds {
            return "Pod lost \(WatchFormat.clock(gap))"
        }
        guard let step = session.activeStep else {
            return session.plan.kind == .free ? "Avg \(WatchFormat.whole(session.averagePower)) W" : ""
        }
        let target: String
        switch step.target {
        case let .power(minWatts, maxWatts):
            target = "\(Int(minWatts.rounded()))-\(Int(maxWatts.rounded())) W"
        case let .heartRate(minBeatsPerMinute, maxBeatsPerMinute):
            return "\(Int(minBeatsPerMinute.rounded()))-\(Int(maxBeatsPerMinute.rounded())) bpm"
        case let .pace(minSecondsPerKilometer, maxSecondsPerKilometer):
            return "\(WatchFormat.pace(minSecondsPerKilometer))-\(WatchFormat.pace(maxSecondsPerKilometer)) /km"
        case .none:
            return step.name
        }
        switch zone {
        case .under: return "↓ Under \(target)"
        case .inTarget: return "✓ In \(target)"
        case .over: return "↑ Over \(target)"
        case .none: return target
        }
    }
}

/// The lower rows of the live screen: lap pace and pace, then distance, heart rate and elapsed time.
private struct LowerMetricRows: View {
    let session: RunSession
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        VStack(spacing: 4) {
            Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
            HStack(spacing: 0) {
                MetricCell(label: "Lap pace", value: WatchFormat.pace(session.splitter.lapPaceSecPerKm), unit: "/km", size: 24)
                Rectangle().fill(Tokens.Watch.hairline).frame(width: 1)
                MetricCell(label: "Pace", value: WatchFormat.pace(speed: session.speed), unit: "/km", size: 24)
                    .padding(.leading, 6)
            }
            .fixedSize(horizontal: false, vertical: true)
            Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
            HStack(spacing: 6) {
                MetricCell(label: "Dist km", value: WatchFormat.kilometers(session.distance), unit: nil, size: 18)
                MetricCell(label: "♥ HR", value: WatchFormat.whole(session.heartRate), unit: nil, size: 18)
                MetricCell(label: "Elapsed", value: WatchFormat.clock(session.elapsed), unit: nil, size: 18)
            }
        }
    }
}

/// A micro label over a number with an optional unit.
private struct MetricCell: View {
    let label: String
    let value: String
    let unit: String?
    var size: CGFloat = 20
    var colour: Color = .white
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            MicroLabel(label, size: 10, colour: Tokens.Watch.label.dimmed(isDimmed))
            HStack(alignment: .firstTextBaseline, spacing: 2) {
                Text(value)
                    .font(Tokens.Font.watchNumber(size: size))
                    .foregroundStyle(colour.dimmed(isDimmed))
                    .contentTransition(.identity)
                if let unit {
                    Text(unit)
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(Tokens.Watch.label.dimmed(isDimmed))
                }
            }
            .lineLimit(1)
            .minimumScaleFactor(0.6)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// A short bar with the target band in the middle and a tick for the live value.
private struct TargetLane: View {
    let minimum: Double
    let maximum: Double
    let value: Double?
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        GeometryReader { geometry in
            let width = geometry.size.width
            let span = max(maximum - minimum, 1)
            let low = minimum - span
            let position = value.map { min(max(($0 - low) / (span * 3), 0), 1) }
            ZStack(alignment: .leading) {
                Capsule().fill(Tokens.Watch.hairline)
                    .frame(height: 3)
                Rectangle().fill(Tokens.Watch.inTarget.opacity(isDimmed ? 0.3 : 0.5))
                    .frame(width: width / 3, height: 3)
                    .offset(x: width / 3)
                if let position {
                    Rectangle().fill(Color.white.dimmed(isDimmed))
                        .frame(width: 2, height: geometry.size.height)
                        .offset(x: max(0, width * position - 1))
                }
            }
            .frame(maxHeight: .infinity)
        }
        .accessibilityHidden(true)
    }
}

/// The compact card of the step that just ended: its average power, pace and heart rate, and the
/// zone against its target. A bar shows the 4 seconds of the card.
private struct CompletedStepCard: View {
    let summary: WatchStepSummary
    let plan: RunPlan
    @Environment(\.isLuminanceReduced) private var isDimmed
    @State private var shown = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Image(systemName: "checkmark")
                    .font(.system(size: 11, weight: .heavy))
                MicroLabel("\(title) done", size: 12, colour: colour)
                Spacer(minLength: 2)
                MicroLabel(zoneText, size: 10, colour: colour)
            }
            .foregroundStyle(colour)
            HStack(alignment: .firstTextBaseline) {
                HStack(alignment: .firstTextBaseline, spacing: 2) {
                    Text(WatchFormat.whole(summary.actualAvgPowerW))
                        .font(Tokens.Font.watchHero(size: 36))
                        .foregroundStyle(colour)
                    Text("W")
                        .font(Tokens.Font.watchMicro(size: 13))
                        .foregroundStyle(colour)
                }
                Spacer(minLength: 2)
                VStack(alignment: .trailing, spacing: 0) {
                    Text("\(WatchFormat.pace(summary.averagePaceSecPerKm)) /km")
                    Text("\(WatchFormat.whole(summary.actualAvgHrBpm)) bpm")
                }
                .font(Tokens.Font.watchNumber(size: 14))
                .foregroundStyle(Color.white.dimmed(isDimmed))
            }
            GeometryReader { geometry in
                Capsule().fill(Tokens.Watch.hairline)
                    .overlay(alignment: .leading) {
                        Capsule().fill(colour)
                            .frame(width: shown ? 0 : geometry.size.width)
                    }
            }
            .frame(height: 3)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        .padding(8)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(isDimmed ? Color.black : Tokens.Watch.raised)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(colour.opacity(0.5), lineWidth: 1)
        )
        .onAppear {
            guard !isDimmed else { return }
            withAnimation(.linear(duration: RunSession.completedCardSeconds)) { shown = true }
        }
        .accessibilityElement(children: .combine)
    }

    private var title: String {
        guard summary.kind == .work else { return summary.name }
        let work = plan.steps.indices.filter { plan.steps[$0].kind == .work }
        guard let place = work.firstIndex(of: summary.stepIndex), !summary.name.contains(where: \.isNumber) else {
            return summary.name
        }
        return "Rep \(place + 1)"
    }

    private var zoneText: String {
        switch summary.powerZone {
        case .under: return "Under"
        case .inTarget: return "In target"
        case .over: return "Over"
        case .none: return ""
        }
    }

    private var colour: Color {
        let base = summary.powerZone == .none ? Tokens.Watch.label : zoneColour(summary.powerZone)
        return base.dimmed(isDimmed)
    }
}

// MARK: - Race

/// The live screen of the half marathon race: the finish time at the present pace, the gap to the
/// goal, the course bar with the fuel marks, the lap pace, the last kilometer and the power cap.
private struct RaceLiveView: View {
    let session: RunSession
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        let projection = session.projection
        VStack(alignment: .leading, spacing: 4) {
            MicroLabel(
                "\(WatchFormat.kilometers(projection?.distanceM ?? 0, decimals: 1)) km, \(WatchFormat.kilometers(projection?.remainingM ?? 0, decimals: 1)) left",
                size: 12,
                colour: Tokens.Watch.label.dimmed(isDimmed)
            )
            .padding(.trailing, 44)
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(WatchFormat.clock(projection?.etaSec ?? 0))
                    .font(Tokens.Font.watchHero(size: 42))
                    .foregroundStyle(deltaColour.dimmed(isDimmed))
                    .contentTransition(.identity)
                    .minimumScaleFactor(0.5)
                    .frame(maxWidth: .infinity, alignment: .leading)
                VStack(alignment: .trailing, spacing: 0) {
                    Text(WatchFormat.signedClock(projection?.deltaSec ?? 0))
                        .font(Tokens.Font.watchNumber(size: 18))
                        .foregroundStyle(deltaColour.dimmed(isDimmed))
                    MicroLabel((projection?.deltaSec ?? 0) <= 0 ? "Ahead" : "Behind", size: 9, colour: Tokens.Watch.label.dimmed(isDimmed))
                }
                .fixedSize()
                .layoutPriority(1)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Projected finish")
            HStack(spacing: 6) {
                if let chip = session.battery.chipText {
                    BatteryChip(text: chip)
                } else {
                    Text("✓ Goal \(WatchFormat.clock(session.race?.goalSec ?? 0))")
                        .font(.system(size: 12, weight: .semibold).monospacedDigit())
                        .foregroundStyle(Tokens.Watch.label.dimmed(isDimmed))
                        .lineLimit(1)
                        .fixedSize()
                }
                if let race = session.race {
                    CourseBar(race: race, progress: projection?.progress ?? 0)
                        .frame(height: 10)
                }
            }
            ZStack(alignment: .top) {
                VStack(spacing: 4) {
                    Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
                    HStack(spacing: 0) {
                        MetricCell(label: "Lap pace", value: WatchFormat.pace(session.splitter.lapPaceSecPerKm), unit: "/km", size: 24)
                        Rectangle().fill(Tokens.Watch.hairline).frame(width: 1)
                        MetricCell(label: "Last km", value: WatchFormat.pace(session.splitter.lastSplit?.durationSec), unit: lastKmDelta, size: 24)
                            .padding(.leading, 6)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
                    HStack(spacing: 6) {
                        MetricCell(label: powerLabel, value: WatchFormat.whole(session.livePower), unit: "W", size: 18, colour: powerColour)
                        MetricCell(label: "Elapsed", value: WatchFormat.clock(session.elapsed), unit: nil, size: 18)
                        MetricCell(label: "♥ HR", value: WatchFormat.whole(session.heartRate), unit: nil, size: 18)
                    }
                }
                .opacity(session.markerFlash == nil ? 1 : 0)
                if let flash = session.markerFlash {
                    MarkerFlashCard(flash: flash)
                }
            }
        }
        .padding(.horizontal, 6)
        .frame(maxHeight: .infinity, alignment: .top)
    }

    private var deltaColour: Color {
        guard let delta = session.projection?.deltaSec else { return .white }
        return delta <= 0 ? Tokens.Watch.inTarget : Tokens.Watch.under
    }

    private var powerLabel: String {
        if let gap = session.podGapSeconds { return "Pod lost \(WatchFormat.clock(gap))" }
        guard let cap = session.race?.powerCapW else { return "Power" }
        return "Power ≤\(Int(cap.rounded()))"
    }

    private var powerColour: Color {
        guard let cap = session.race?.powerCapW, let power = session.livePower else { return .white }
        return power > cap ? Tokens.Watch.over : .white
    }

    /// The last kilometer against the goal pace, such as `−2s`.
    private var lastKmDelta: String? {
        guard let split = session.splitter.lastSplit, let race = session.race else { return nil }
        let delta = Int((split.durationSec.rounded() - race.goalPaceSecPerKm.rounded()))
        if delta == 0 { return "0s" }
        return delta < 0 ? "\u{2212}\(-delta)s" : "+\(delta)s"
    }
}

/// The race course as 5 equal segments, with the fuel marks and a tick at the position of the runner.
private struct CourseBar: View {
    let race: RaceGoal
    let progress: Double
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        GeometryReader { geometry in
            let width = geometry.size.width
            let ends = race.segmentEnds(count: 5)
            let gap: CGFloat = 2
            let segment = (width - gap * 4) / 5
            ZStack(alignment: .leading) {
                HStack(spacing: gap) {
                    ForEach(Array(ends.enumerated()), id: \.offset) { index, end in
                        let start = index == 0 ? 0 : ends[index - 1]
                        let share = min(max((progress * race.distanceM - start) / max(end - start, 1), 0), 1)
                        Capsule().fill(Tokens.Watch.hairline)
                            .overlay(alignment: .leading) {
                                Capsule().fill(Tokens.Watch.inTarget.dimmed(isDimmed))
                                    .frame(width: segment * share)
                            }
                            .frame(width: segment, height: 4)
                    }
                }
                ForEach(race.fuelMarksM, id: \.self) { mark in
                    Rectangle().fill(Tokens.Watch.under.dimmed(isDimmed))
                        .frame(width: 2, height: geometry.size.height * 0.7)
                        .offset(x: width * mark / race.distanceM - 1)
                }
                Rectangle().fill(Color.white.dimmed(isDimmed))
                    .frame(width: 2, height: geometry.size.height)
                    .offset(x: max(0, width * min(max(progress, 0), 1) - 1))
            }
            .frame(maxHeight: .infinity)
        }
        .accessibilityHidden(true)
    }
}

/// The flash after a press at a course marker: the kilometer that the distance snapped to, or no marker.
private struct MarkerFlashCard: View {
    let flash: RunSession.MarkerFlash

    var body: some View {
        VStack(spacing: 4) {
            MicroLabel("Action button or double tap", size: 11, colour: Tokens.Watch.action)
            Text(text)
                .font(Tokens.Font.watchHero(size: 30))
                .foregroundStyle(.white)
        }
        .frame(maxWidth: .infinity, minHeight: 92)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Tokens.Watch.raised))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(Tokens.Watch.action, lineWidth: 1.5)
        )
        .accessibilityElement(children: .combine)
    }

    private var text: String {
        switch flash {
        case let .snapped(kilometer): return "KM \(kilometer) ✓"
        case .noMarker: return "No marker"
        }
    }
}

// MARK: - Controls

/// The controls page left of the live screen: pause, lap or marker, and finish.
private struct ControlsPage: View {
    let session: RunSession
    let back: () -> Void

    var body: some View {
        ScrollView {
            VStack(spacing: 8) {
                MicroLabel("Controls", size: 13)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button {
                    session.pause()
                } label: {
                    Label("Pause", systemImage: "pause.fill")
                }
                .buttonStyle(WatchButtonStyle(.primary))
                if session.race != nil {
                    Button {
                        session.snapMarker()
                        back()
                    } label: {
                        Label("Km marker", systemImage: "flag.fill")
                    }
                    .buttonStyle(WatchButtonStyle(.action))
                    .handGestureShortcut(.primaryAction)
                } else if !session.plan.steps.isEmpty {
                    Button {
                        session.lap()
                        back()
                    } label: {
                        Label("Lap", systemImage: "arrow.triangle.2.circlepath")
                    }
                    .buttonStyle(WatchButtonStyle(.secondary))
                    .handGestureShortcut(.primaryAction)
                }
                Button {
                    Task { await session.end() }
                } label: {
                    Label("Finish", systemImage: "stop.fill")
                }
                .buttonStyle(WatchButtonStyle(.secondary))
                .padding(.top, 8)
                if let lowPower = session.battery.lowPowerText {
                    Text(lowPower)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Tokens.Watch.under)
                }
            }
            .padding(.horizontal, 4)
        }
    }
}

/// The battery chip of the live screens, such as `Watch 15%`.
private struct BatteryChip: View {
    let text: String
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "battery.25percent")
                .font(.system(size: 11, weight: .semibold))
            Text(text)
                .font(.system(size: 12, weight: .semibold).monospacedDigit())
        }
        .foregroundStyle(Tokens.Watch.under.dimmed(isDimmed))
        .lineLimit(1)
        .fixedSize()
        .accessibilityElement(children: .combine)
    }
}

/// The offer to save the run now at a low battery. It does not block the live screen: the run goes on
/// until the runner taps it. A tap ends the run and saves it, the same as Finish.
private struct SaveNowPill: View {
    let battery: WatchBatteryStatus
    let save: () -> Void

    var body: some View {
        Button(action: save) {
            HStack(spacing: 6) {
                Image(systemName: "battery.0percent")
                    .font(.system(size: 14, weight: .bold))
                Text("Save now")
                    .font(.system(size: 16, weight: .bold))
                if let percent = battery.percent {
                    Text("\(percent)%")
                        .font(.system(size: 14, weight: .semibold).monospacedDigit())
                }
            }
            .foregroundStyle(Tokens.Watch.ground)
            .padding(.horizontal, 16)
            .frame(minHeight: Tokens.Watch.touchTarget)
            .background(Capsule().fill(Tokens.Watch.under))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .padding(.bottom, 2)
        .accessibilityLabel("Save the run now")
        .accessibilityHint("The watch battery is low.")
    }
}

// MARK: - Paused

/// The paused screen: the reason badge, the strip, the time and distance, and the actions.
/// Resume sits apart from Finish and Discard, so a tap in motion does not end the run.
private struct PausedView: View {
    let session: RunSession
    let discard: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 4) {
                    Image(systemName: "pause.fill")
                        .font(.system(size: 12, weight: .heavy))
                        .foregroundStyle(Tokens.Watch.under)
                    MicroLabel("Paused", size: 14, colour: Tokens.Watch.under)
                }
                HStack(spacing: 4) {
                    ReasonBadge(text: "Manual pause", active: session.pauseReason == .manual)
                    ReasonBadge(text: "Auto-paused", active: session.pauseReason == .auto)
                }
                if !session.plan.steps.isEmpty {
                    WorkoutStrip(plan: session.plan, activeIndex: session.recorder.state.activeStepIndex, progress: nil)
                        .frame(height: 6)
                }
                HStack(alignment: .firstTextBaseline) {
                    Text(WatchFormat.clock(session.elapsed))
                        .font(Tokens.Font.watchHero(size: 40))
                        .foregroundStyle(.white)
                    Spacer(minLength: 2)
                    VStack(alignment: .trailing, spacing: 0) {
                        Text(WatchFormat.kilometers(session.distance))
                            .font(Tokens.Font.watchNumber(size: 24))
                            .foregroundStyle(.white)
                        MicroLabel("Km", size: 10)
                    }
                }
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                Text(averageLine)
                    .font(.system(size: 14).monospacedDigit())
                    .foregroundStyle(Tokens.Watch.label)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                Button {
                    session.resume()
                } label: {
                    Label("Resume", systemImage: "play.fill")
                }
                .buttonStyle(WatchButtonStyle(.primary))
                .padding(.top, 6)
                HStack(spacing: 10) {
                    Button {
                        Task { await session.end() }
                    } label: {
                        ViewThatFits(in: .horizontal) {
                            Label("Finish", systemImage: "stop.fill")
                            Text("Finish")
                        }
                    }
                    .buttonStyle(WatchButtonStyle(.secondary))
                    Button("Discard", action: discard)
                        .buttonStyle(WatchButtonStyle(.outline))
                }
                .padding(.top, 18)
            }
            .padding(.horizontal, 4)
        }
    }

    private var averageLine: String {
        let pace = session.distance >= 10 ? WatchFormat.pace(session.elapsed / session.distance * 1000) : "--:--"
        return "Avg \(pace) /km, \(WatchFormat.whole(session.averagePower)) W"
    }
}

/// A badge for a pause reason. The active reason is bright, the other reason is dim.
private struct ReasonBadge: View {
    let text: String
    let active: Bool

    var body: some View {
        MicroLabel(text, size: 10, colour: active ? Tokens.Watch.under : Tokens.Watch.label.opacity(0.5))
            .padding(.horizontal, 6)
            .padding(.vertical, 3)
            .overlay(
                Capsule().strokeBorder(active ? Tokens.Watch.under : Tokens.Watch.label.opacity(0.3), lineWidth: 1)
            )
            .accessibilityAddTraits(active ? .isSelected : [])
    }
}

/// The confirmation of a discard. The runner holds the button for 2 seconds while the ring fills.
/// A release before the end resets the ring. Keep run goes back to the paused screen.
private struct HoldToDiscardView: View {
    let session: RunSession
    let keep: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                MicroLabel("Discard run?", size: 14, colour: Tokens.Watch.over)
                HStack(alignment: .firstTextBaseline) {
                    HStack(alignment: .firstTextBaseline, spacing: 2) {
                        Text(WatchFormat.kilometers(session.distance))
                            .font(Tokens.Font.watchHero(size: 40))
                            .foregroundStyle(.white)
                        Text("km")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(Tokens.Watch.label)
                    }
                    Spacer(minLength: 2)
                    VStack(alignment: .trailing, spacing: 0) {
                        Text(WatchFormat.clock(session.elapsed))
                            .font(Tokens.Font.watchNumber(size: 20))
                            .foregroundStyle(.white)
                        MicroLabel("Time", size: 10)
                    }
                }
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                Text("Cannot be undone")
                    .font(.system(size: 14))
                    .foregroundStyle(Tokens.Watch.label)
                HoldToConfirmButton(
                    title: "Hold 2 s to discard",
                    fill: Tokens.Watch.discard,
                    accessibilityHint: "Hold for 2 seconds. This cannot be undone."
                ) {
                    session.discard()
                }
                .padding(.top, 8)
                Button("Keep run", action: keep)
                    .buttonStyle(WatchButtonStyle(.keep))
                    .padding(.top, 24)
            }
            .padding(.horizontal, 4)
        }
    }
}

// MARK: - After the finish

/// The summary after the finish: the distance and time, the strip, the share in target, the rep
/// laps or a 2 by 2 grid of averages, the save state, and Done.
private struct RunSavedView: View {
    let session: RunSession
    let queued: Bool
    let healthSaved: Bool
    let close: () -> Void
    @State private var showLaps = false

    var body: some View {
        let totals = session.totals
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 4) {
                    Image(systemName: queued ? "checkmark" : "exclamationmark.circle")
                        .font(.system(size: 12, weight: .heavy))
                    MicroLabel(queued ? "Run saved" : "Not saved", size: 14, colour: queued ? Tokens.Watch.inTarget : Tokens.Watch.over)
                }
                .foregroundStyle(queued ? Tokens.Watch.inTarget : Tokens.Watch.over)
                MicroLabel(session.plan.name, size: 11)
                HStack(alignment: .firstTextBaseline) {
                    HStack(alignment: .firstTextBaseline, spacing: 2) {
                        Text(WatchFormat.kilometers(totals?.distanceM ?? session.distance))
                            .font(Tokens.Font.watchHero(size: 44))
                            .foregroundStyle(.white)
                        Text("km")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(Tokens.Watch.label)
                    }
                    Spacer(minLength: 2)
                    VStack(alignment: .trailing, spacing: 0) {
                        Text(WatchFormat.clock(totals?.movingSec ?? session.elapsed))
                            .font(Tokens.Font.watchNumber(size: 22))
                            .foregroundStyle(.white)
                        MicroLabel("Time", size: 10)
                    }
                }
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                if !session.plan.steps.isEmpty {
                    WorkoutStrip(plan: session.plan, activeIndex: nil, progress: nil)
                        .frame(height: 7)
                }
                HStack(spacing: 6) {
                    if let share = totals?.inTargetShare {
                        HStack(spacing: 3) {
                            Image(systemName: "checkmark")
                                .font(.system(size: 10, weight: .heavy))
                            Text("\(Int((share * 100).rounded()))% in target")
                                .font(.system(size: 13, weight: .bold).monospacedDigit())
                        }
                        .foregroundStyle(Tokens.Watch.inTarget)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(Capsule().fill(Tokens.Watch.inTarget.opacity(0.14)))
                    }
                    Spacer(minLength: 0)
                }
                if session.totalPowerGapSeconds > 0 {
                    Text("Power gap \(WatchFormat.clock(session.totalPowerGapSeconds))")
                        .font(.system(size: 14, weight: .semibold).monospacedDigit())
                        .foregroundStyle(Tokens.Watch.label)
                }
                if !reps.isEmpty {
                    Button {
                        showLaps.toggle()
                    } label: {
                        HStack {
                            MicroLabel(showLaps ? "Show totals" : "View \(reps.count) rep laps", size: 12)
                            Spacer()
                            Image(systemName: showLaps ? "chevron.up" : "arrow.right")
                                .font(.system(size: 12, weight: .bold))
                                .foregroundStyle(Tokens.Watch.label)
                        }
                        .frame(minHeight: Tokens.Watch.touchTarget)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
                if showLaps {
                    RepLaps(reps: reps)
                } else {
                    TotalsGrid(totals: totals)
                }
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(saveLines, id: \.self) { Text($0) }
                }
                    .font(.system(size: 12))
                    .foregroundStyle(queued && healthSaved ? Tokens.Watch.label : Tokens.Watch.over)
                Button("Done", action: close)
                    .buttonStyle(WatchButtonStyle(.primary))
                    .padding(.top, 6)
            }
            .padding(.horizontal, 4)
        }
    }

    private var reps: [WatchStepSummary] {
        (session.finished?.steps ?? []).filter { $0.kind == .work }
    }

    private var saveLines: [String] {
        [
            queued ? "Queued for upload" : "Recording not saved",
            healthSaved ? "Saved to Health" : "Not saved to Health",
        ]
    }
}

/// The 2 by 2 grid of averages after the finish.
private struct TotalsGrid: View {
    let totals: RunTotals?

    var body: some View {
        VStack(spacing: 4) {
            Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
            HStack(spacing: 0) {
                MetricCell(label: "Avg pace", value: WatchFormat.pace(totals?.averagePaceSecPerKm), unit: "/km", size: 22)
                Rectangle().fill(Tokens.Watch.hairline).frame(width: 1)
                MetricCell(label: "Avg power", value: WatchFormat.whole(totals?.averagePowerW), unit: "W", size: 22)
                    .padding(.leading, 6)
            }
            .fixedSize(horizontal: false, vertical: true)
            Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
            HStack(spacing: 0) {
                MetricCell(label: "Avg HR", value: WatchFormat.whole(totals?.averageHeartRateBpm), unit: "bpm", size: 22)
                Rectangle().fill(Tokens.Watch.hairline).frame(width: 1)
                MetricCell(label: "Cadence", value: WatchFormat.whole(totals?.averageCadenceSpm), unit: "spm", size: 22)
                    .padding(.leading, 6)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// The work steps of the run: the average power, the pace and the zone of each rep.
private struct RepLaps: View {
    let reps: [WatchStepSummary]

    private static let place: CGFloat = 34
    private static let mark: CGFloat = 14

    private func spoken(index: Int, rep: WatchStepSummary) -> String {
        var parts = ["Rep \(index + 1)"]
        if rep.actualAvgPowerW != nil { parts.append("\(WatchFormat.whole(rep.actualAvgPowerW)) watts") }
        if rep.averagePaceSecPerKm != nil { parts.append("\(WatchFormat.pace(rep.averagePaceSecPerKm)) per kilometer") }
        switch rep.powerZone {
        case .under: parts.append("under target")
        case .inTarget: parts.append("in target")
        case .over: parts.append("over target")
        case .none: break
        }
        return parts.joined(separator: ", ")
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                MicroLabel("Rep", size: 11).frame(width: Self.place, alignment: .leading)
                MicroLabel("W", size: 11).frame(maxWidth: .infinity, alignment: .trailing)
                MicroLabel("/km", size: 11).frame(maxWidth: .infinity, alignment: .trailing)
                Color.clear.frame(width: Self.mark, height: 1)
            }
            .accessibilityHidden(true)
            ForEach(Array(reps.enumerated()), id: \.offset) { index, rep in
                HStack(spacing: 6) {
                    MicroLabel("\(index + 1)", size: 12)
                        .frame(width: Self.place, alignment: .leading)
                    Text(WatchFormat.whole(rep.actualAvgPowerW))
                        .font(Tokens.Font.watchNumber(size: 17))
                        .foregroundStyle(rep.powerZone == .none ? .white : zoneColour(rep.powerZone))
                        .frame(maxWidth: .infinity, alignment: .trailing)
                    Text(WatchFormat.pace(rep.averagePaceSecPerKm))
                        .font(Tokens.Font.watchNumber(size: 17))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                    Image(systemName: rep.powerZone == .inTarget ? "checkmark" : "minus")
                        .font(.system(size: 10, weight: .heavy))
                        .foregroundStyle(rep.powerZone == .inTarget ? Tokens.Watch.inTarget : Tokens.Watch.label.opacity(0.5))
                        .frame(width: Self.mark, alignment: .trailing)
                }
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .frame(minHeight: 30)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(spoken(index: index, rep: rep))
                Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
            }
        }
    }
}

/// The end of a run that failed: the message, the time and distance up to the failure, and Done.
private struct RunFailedView: View {
    let session: RunSession
    let message: String
    let close: () -> Void

    var body: some View {
        ScrollView {
            VStack(spacing: 6) {
                Image(systemName: "exclamationmark.circle")
                    .font(.system(size: 22, weight: .semibold))
                    .foregroundStyle(Tokens.Watch.over)
                Text(WatchFormat.kilometers(session.distance) + " km")
                    .font(Tokens.Font.watchHero(size: 30))
                    .foregroundStyle(.white)
                Text(WatchFormat.clock(session.elapsed))
                    .font(Tokens.Font.watchNumber(size: 17))
                    .foregroundStyle(Tokens.Watch.label)
                Text(message)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Tokens.Watch.over)
                    .multilineTextAlignment(.center)
                if session.finished != nil {
                    MicroLabel("Samples kept", size: 11)
                }
                Button("Done", action: close)
                    .buttonStyle(WatchButtonStyle(.primary))
                    .padding(.top, 4)
            }
            .padding(.horizontal, 6)
        }
    }
}
