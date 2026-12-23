import LeveretCore
import SwiftUI

/// The screens of one run: the armed pre-run screen, the live screens with the controls page,
/// the paused screen with the hold-to-discard confirmation, and the summary after the finish.
struct ActiveRunView: View {
    let session: RunSession
    let close: () -> Void
    /// The page of the live screens: 0 is the controls page, 1 is the live screen, 2 is the route.
    @State private var page = 1
    /// The zoom step of the route page. It stays when the runner leaves the page.
    @State private var routeZoom = Double(RouteZoom.standard.rawValue)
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
                    .overlay(alignment: .bottom) { saveNow }
                    .tag(1)
                    if let follower = session.follower {
                        RouteView(
                            line: follower.line,
                            guidance: follower.guidance,
                            metrics: RouteMetrics(
                                pace: WatchFormat.pace(speed: session.speed),
                                power: WatchFormat.whole(session.livePower),
                                distanceM: session.distance
                            ),
                            crown: $routeZoom
                        )
                        .overlay(alignment: .bottom) {
                            if let card = session.completedCard {
                                CompletedStepCard(summary: card, plan: session.plan)
                                    .padding(.horizontal, 6)
                            }
                        }
                        .overlay(alignment: .bottom) { saveNow }
                        .tag(2)
                    }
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

    @ViewBuilder private var saveNow: some View {
        if session.battery.offersSaveNow {
            SaveNowPill(battery: session.battery) {
                Task { await session.end() }
            }
        }
    }
}

// MARK: - Pre-run

/// The armed pre-run screen: the workout, three equal sensor checks, the power lock, the auto-pause and
/// Water Lock summary, the orange instant start, and a start without all checks.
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
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline) {
                        name
                        Spacer(minLength: 4)
                        minutes
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        name
                        minutes
                    }
                }
                if !session.plan.steps.isEmpty {
                    WorkoutStrip(plan: session.plan, activeIndex: nil, progress: nil)
                        .frame(height: 7)
                }
                // Above the checks, so the smallest watch shows it without a scroll.
                if let warning = session.targetCheck.warning {
                    Text(warning)
                        .watchFont(.text(.semibold), size: 13)
                        .foregroundStyle(Tokens.Watch.under)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let race = session.race {
                    Text(raceLine(race))
                        .watchFont(.number, size: 14)
                        .foregroundStyle(Tokens.Watch.label)
                }
                if session.plan.route != nil {
                    ReadyRouteRow(name: session.routeName)
                }
                HStack(spacing: 6) {
                    SensorPill(name: powerCheck.name, check: powerCheck.check)
                    SensorPill(name: "GPS", check: session.gpsCheck)
                    SensorPill(name: "HR", check: session.heartRateCheck)
                }
                lockLine
                    .frame(maxWidth: .infinity)
                HStack(spacing: 10) {
                    MicroLabel("Auto-pause \(session.autoPauseEnabled ? "on" : "off")", size: 11)
                    MicroLabel("Water lock \(session.settings.waterLockAtStart ? "on" : "off")", size: 11)
                }
                .frame(maxWidth: .infinity)
                if let lowPower = session.battery.lowPowerText {
                    Text(lowPower)
                        .watchFont(.text(.semibold), size: 13)
                        .foregroundStyle(Tokens.Watch.under)
                        .frame(maxWidth: .infinity)
                }
                Button {
                    Task { await session.start() }
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "arrow.left")
                            .watchFont(.text(.bold), size: 18)
                        VStack(alignment: .leading, spacing: 0) {
                            MicroLabel("Action button", size: 10, colour: .white)
                            Text("Instant start")
                                .watchFont(.text(.heavy), size: 19)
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
                        HStack(spacing: 6) {
                            Text("Start anyway")
                            if waitsForPod {
                                MicroLabel("Watch power", size: 10)
                            }
                        }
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

    private var name: some View {
        Text(session.plan.name)
            .watchFont(.text(.bold), size: 20)
            .foregroundStyle(.white)
            .lineLimit(2)
            .minimumScaleFactor(0.8)
    }

    @ViewBuilder private var minutes: some View {
        if let planned = session.plan.plannedText {
            Text(planned)
                .watchFont(.number, size: 17)
                .foregroundStyle(Tokens.Watch.label)
                .lineLimit(1)
        }
    }

    /// `true` while the preference waits for a pod that is not connected yet.
    private var waitsForPod: Bool {
        session.settings.powerSource.waitsForPod && session.podCheck != .locked
    }

    /// The power check: the pod, or the watch when the run will record watch power without waiting.
    ///
    /// A pod that Bluetooth cannot reach keeps the pod check with its cross, so the runner sees why.
    private var powerCheck: (name: String, check: RunSession.SensorCheck) {
        let usesWatch = session.settings.powerSource == .watch
            || (session.settings.powerSource == .auto && session.podCheck == .searching)
        return usesWatch ? ("Watch", .locked) : ("Pod", session.podCheck)
    }

    /// The source that a start locks and the power window, such as `Power: Pod` and `10 s`.
    private var lockLine: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(waitsForPod ? "Waiting for pod" : "Power: \(session.plannedPowerSource == .pod ? "Pod" : "Watch")")
                .watchFont(.text(.semibold), size: 15)
                .foregroundStyle(.white)
            Text("\(session.settings.powerSmoothing.seconds) s")
                .watchFont(.number, size: 15)
                .foregroundStyle(Tokens.Watch.label)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .accessibilityElement(children: .combine)
    }

    private func raceLine(_ race: RaceGoal) -> String {
        let goal = "Goal \(WatchFormat.clock(race.goalSec))"
        guard let cap = race.powerCapW else { return goal }
        return "\(goal), ≤\(WatchNumber.text(cap)) W"
    }
}

/// The route of the run on the pre-run screen: its name, or that its file is not on the watch. The run starts in both cases.
struct ReadyRouteRow: View {
    let name: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            MicroLabel("Route", size: 11)
            Spacer(minLength: 2)
            Text(name ?? "Not on watch")
                .watchFont(.text(.semibold), size: 15)
                .foregroundStyle(name == nil ? Tokens.Watch.under : .white)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .accessibilityElement(children: .combine)
    }
}

/// One of the three equal sensor checks: a check mark when the sensor is ready.
private struct SensorPill: View {
    let name: String
    let check: RunSession.SensorCheck

    var body: some View {
        HStack(spacing: 3) {
            Text(name.uppercased())
                .watchFont(.micro, size: 13)
            Image(systemName: symbol)
                .watchFont(.text(.heavy), size: 11)
        }
        .foregroundStyle(colour)
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        .padding(.horizontal, 4)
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

/// The live screen of a prepared run or an open run.
///
/// The top rows keep the active step live: its name, the strip, the power and the time left.
/// When a step ends, the card of that step covers only the lower rows for 4 seconds.
/// On the always-on screen every element keeps its coordinates: only the luminance changes.
/// The text grows only a little with the text size, so the layout stays the same on every case size.
private struct LiveRunView: View {
    let session: RunSession
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            MicroLabel(stepTitle, size: 13, colour: Tokens.Watch.label.dimmed(isDimmed), role: .live)
                .padding(.trailing, 44)
            WorkoutStrip(plan: session.plan, activeIndex: session.recorder.state.activeStepIndex, progress: stepProgress)
                .frame(height: 7)
                .opacity(session.plan.steps.isEmpty ? 0 : 1)
            // The time left keeps its full width. The power shrinks into the rest of the row, so no digit drops.
            HStack(alignment: .firstTextBaseline, spacing: 2) {
                Text(WatchFormat.whole(session.livePower))
                    .watchFont(.hero, size: 62)
                    .foregroundStyle(zone == .none ? Color.white.dimmed(isDimmed) : zoneColour(zone).dimmed(isDimmed))
                    .contentTransition(.identity)
                    .minimumScaleFactor(0.4)
                    .layoutPriority(1)
                Text("W")
                    .watchFont(.micro, size: 16, role: .live)
                    .foregroundStyle(Tokens.Watch.label.dimmed(isDimmed))
                    .fixedSize()
                Spacer(minLength: 2)
                VStack(alignment: .trailing, spacing: 0) {
                    Text(remainingText)
                        .watchFont(.number, size: 26, role: .live)
                        .foregroundStyle(Color.white.dimmed(isDimmed))
                        .contentTransition(.identity)
                    MicroLabel(remainingLabel, size: 10, colour: Tokens.Watch.label.dimmed(isDimmed), role: .live)
                }
                .fixedSize()
                .layoutPriority(2)
            }
            .lineLimit(1)
            .accessibilityElement(children: .combine)
            .accessibilityValue(zoneLabel)
            TargetRow(status: status, target: session.activeStep?.target ?? .none, power: session.livePower, chip: session.battery.chipText)
                .frame(minHeight: 16)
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
            return session.plan.kind == .free ? "Open run" : session.plan.name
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
        case let .meters(value): return "\(WatchNumber.text(value)) m"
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

    /// The zone and the target of the active step, such as `In` and `285–300 W`, or the gap of a lost pod.
    private var status: TargetStatus {
        if let gap = session.podGapSeconds {
            return TargetStatus(symbol: nil, word: nil, detail: "Pod lost \(WatchFormat.clock(gap))", colour: Tokens.Watch.label)
        }
        guard let step = session.activeStep else {
            let detail = session.plan.kind == .free ? "Avg \(WatchFormat.whole(session.averagePower)) W" : ""
            return TargetStatus(symbol: nil, word: nil, detail: detail, colour: Tokens.Watch.label)
        }
        switch step.target {
        case let .power(minWatts, maxWatts):
            return .power(zone, minWatts: minWatts, maxWatts: maxWatts)
        case let .heartRate(minBeatsPerMinute, maxBeatsPerMinute):
            let detail = "\(WatchNumber.text(minBeatsPerMinute))\u{2013}\(WatchNumber.text(maxBeatsPerMinute)) bpm"
            return TargetStatus(symbol: nil, word: nil, detail: detail, colour: Tokens.Watch.label)
        case let .pace(minSecondsPerKilometer, maxSecondsPerKilometer):
            let detail = "\(WatchFormat.pace(minSecondsPerKilometer))\u{2013}\(WatchFormat.pace(maxSecondsPerKilometer)) /km"
            return TargetStatus(symbol: nil, word: nil, detail: detail, colour: Tokens.Watch.label)
        case .none:
            return TargetStatus(symbol: nil, word: nil, detail: step.name, colour: Tokens.Watch.label)
        }
    }
}

/// The state under the main number: a zone mark and word in the zone colour, then the target.
struct TargetStatus {
    let symbol: String?
    let word: String?
    let detail: String
    let colour: Color

    func with(word: String?) -> TargetStatus {
        TargetStatus(symbol: symbol, word: word, detail: detail, colour: colour)
    }

    /// The power target with the zone of the live power, such as `Under` and `285–300 W`.
    static func power(_ zone: TargetZoneStatus, minWatts: Double, maxWatts: Double) -> TargetStatus {
        let target = "\(WatchNumber.text(minWatts))\u{2013}\(WatchNumber.text(maxWatts)) W"
        let colour = zoneColour(zone)
        switch zone {
        case .under: return TargetStatus(symbol: "arrow.down", word: "Under", detail: target, colour: colour)
        case .inTarget: return TargetStatus(symbol: "checkmark", word: "In", detail: target, colour: colour)
        case .over: return TargetStatus(symbol: "arrow.up", word: "Over", detail: target, colour: colour)
        case .none: return TargetStatus(symbol: nil, word: nil, detail: target, colour: Tokens.Watch.label)
        }
    }
}

/// The row under the main number: the state with the target, then the target bar or the battery.
///
/// The target is the main instruction of a step, so its numbers never shrink and never lose a digit. On a small
/// case or with large text, the bar gets shorter first, then the word gets smaller, and then the bar goes away.
/// A low battery stays in the row.
/// The row measures the longest word, so the bar keeps its size when the zone changes.
struct TargetRow: View {
    let status: TargetStatus
    let target: PreparedStepTarget
    let power: Double?
    let chip: String?
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        ViewThatFits(in: .horizontal) {
            row(wordSize: 14, laneWidth: 54)
            row(wordSize: 14, laneWidth: 40)
            row(wordSize: 12, laneWidth: 28)
            row(wordSize: 11, laneWidth: 20)
            row(wordSize: 11, laneWidth: nil)
            row(wordSize: 11, laneWidth: nil, isChipShort: true)
            // The battery needs the place of the word. The symbol and the colour still show the zone.
            row(wordSize: nil, laneWidth: nil, isChipShort: true)
            // A long text without a target, such as a step name, can still shrink.
            StatusLine(status: status, isDimmed: isDimmed)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func row(wordSize: CGFloat?, laneWidth: CGFloat?, isChipShort: Bool = false) -> some View {
        HStack(spacing: 6) {
            ZStack(alignment: .leading) {
                StatusLine(status: status.with(word: wordSize == nil || status.word == nil ? nil : "Under"), isDimmed: isDimmed, wordSize: wordSize ?? 14)
                    .hidden()
                StatusLine(status: status.with(word: wordSize == nil ? nil : status.word), isDimmed: isDimmed, wordSize: wordSize ?? 14)
            }
            .fixedSize()
            Spacer(minLength: 0)
            if let chip {
                BatteryChip(text: chip, isShort: isChipShort)
            } else if let laneWidth, case let .power(minWatts, maxWatts) = target {
                TargetLane(minimum: minWatts, maximum: maxWatts, value: power)
                    .frame(width: laneWidth, height: 8)
            }
        }
    }
}

/// One line with the symbol, the word and the detail of a ``TargetStatus``.
private struct StatusLine: View {
    let status: TargetStatus
    let isDimmed: Bool
    var wordSize: CGFloat = 14

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            if let symbol = status.symbol {
                Image(systemName: symbol)
                    .watchFont(.text(.heavy), size: 11, role: .live)
                    .foregroundStyle(status.colour.dimmed(isDimmed))
            }
            if let word = status.word {
                Text(word)
                    .watchFont(.text(.bold), size: wordSize, role: .live)
                    .foregroundStyle(status.colour.dimmed(isDimmed))
            }
            Text(status.detail)
                .watchFont(.text(.medium), size: 14, role: .live)
                .foregroundStyle((status.symbol == nil ? status.colour : Color.white).dimmed(isDimmed))
        }
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        .accessibilityElement(children: .combine)
    }
}

/// The lower rows of the live screen: lap pace and pace, then distance, heart rate and elapsed time.
private struct LowerMetricRows: View {
    let session: RunSession

    var body: some View {
        VStack(spacing: 4) {
            Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
            HStack(spacing: 0) {
                MetricCell(label: "Lap pace", value: WatchFormat.pace(session.splitter.lapPaceSecPerKm), unit: "/km", size: 24, role: .live)
                Rectangle().fill(Tokens.Watch.hairline).frame(width: 1)
                MetricCell(label: "Pace", value: WatchFormat.pace(speed: session.speed), unit: "/km", size: 24, role: .live)
                    .padding(.leading, 6)
            }
            .fixedSize(horizontal: false, vertical: true)
            Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
            HStack(spacing: 6) {
                MetricCell(label: "Dist", labelUnit: "km", value: WatchFormat.kilometers(session.distance), unit: nil, size: 18, role: .live)
                MetricCell(label: "\u{2665} HR", value: WatchFormat.whole(session.heartRate), unit: nil, size: 18, role: .live)
                MetricCell(label: "Elapsed", value: WatchFormat.clock(session.elapsed), unit: nil, size: 18, role: .live)
            }
        }
    }
}

/// A micro label over a number with an optional unit.
///
/// The `labelUnit` follows the label in a dimmer colour, such as `DIST KM`. A live cell grows only a little with
/// the text size. A content cell follows the text size and lets the number shrink to fit its column.
struct MetricCell: View {
    let label: String
    var labelUnit: String?
    let value: String
    let unit: String?
    var size: CGFloat = 20
    var labelSize: CGFloat = 10
    var colour: Color = .white
    var role: WatchTextRole = .content
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 4) {
                MicroLabel(label, size: labelSize, colour: Tokens.Watch.label.dimmed(isDimmed), role: role)
                if let labelUnit {
                    MicroLabel(labelUnit, size: labelSize, colour: Tokens.Watch.label.opacity(0.6).dimmed(isDimmed), role: role)
                }
            }
            HStack(alignment: .firstTextBaseline, spacing: 2) {
                Text(value)
                    .watchFont(.number, size: size, role: role)
                    .foregroundStyle(colour.dimmed(isDimmed))
                    .contentTransition(.identity)
                if let unit {
                    Text(unit)
                        .watchFont(.text(.medium), size: 10, role: role)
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
                    .watchFont(.text(.heavy), size: 11, role: .live)
                MicroLabel("\(title) done", size: 12, colour: colour, role: .live)
                Spacer(minLength: 2)
                MicroLabel(zoneText, size: 10, colour: colour, role: .live)
            }
            .foregroundStyle(colour)
            HStack(alignment: .firstTextBaseline) {
                HStack(alignment: .firstTextBaseline, spacing: 2) {
                    Text(WatchFormat.whole(summary.actualAvgPowerW))
                        .watchFont(.hero, size: 36)
                        .foregroundStyle(colour)
                    Text("W")
                        .watchFont(.micro, size: 13, role: .live)
                        .foregroundStyle(colour)
                }
                Spacer(minLength: 2)
                VStack(alignment: .trailing, spacing: 0) {
                    Text("\(WatchFormat.pace(summary.averagePaceSecPerKm)) /km")
                    Text("\(WatchFormat.whole(summary.actualAvgHrBpm)) bpm")
                }
                .watchFont(.number, size: 14, role: .live)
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
            HStack(spacing: 8) {
                MicroLabel(
                    "\(WatchFormat.kilometers(projection?.distanceM ?? 0, decimals: 1)) km",
                    size: 12,
                    colour: Tokens.Watch.label.dimmed(isDimmed),
                    role: .live
                )
                MicroLabel(
                    "\(WatchFormat.kilometers(projection?.remainingM ?? 0, decimals: 1)) left",
                    size: 12,
                    colour: Tokens.Watch.label.dimmed(isDimmed),
                    role: .live
                )
            }
            .padding(.trailing, 44)
            if let race = session.race {
                CourseBar(race: race, progress: projection?.progress ?? 0)
                    .frame(height: 10)
            }
            // The gap to the goal sits on the label row, so the finish time has the full width of the screen.
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    MicroLabel("ETA", size: 10, colour: Tokens.Watch.label.dimmed(isDimmed), role: .live)
                    Spacer(minLength: 4)
                    Text(WatchFormat.signedClock(projection?.deltaSec ?? 0))
                        .watchFont(.number, size: 18, role: .live)
                        .foregroundStyle(deltaColour.dimmed(isDimmed))
                    MicroLabel(
                        (projection?.deltaSec ?? 0) <= 0 ? "Ahead" : "Behind",
                        size: 9,
                        colour: Tokens.Watch.label.dimmed(isDimmed),
                        role: .live
                    )
                }
                Text(WatchFormat.clock(projection?.etaSec ?? 0))
                    .watchFont(.hero, size: 42)
                    .foregroundStyle(deltaColour.dimmed(isDimmed))
                    .contentTransition(.identity)
                    .minimumScaleFactor(0.5)
            }
            .lineLimit(1)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Projected finish")
            HStack(spacing: 6) {
                StatusLine(status: goalStatus, isDimmed: isDimmed)
                Spacer(minLength: 2)
                if let chip = session.battery.chipText {
                    BatteryChip(text: chip)
                }
            }
            .frame(minHeight: 16)
            ZStack(alignment: .top) {
                VStack(spacing: 4) {
                    Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
                    HStack(spacing: 0) {
                        MetricCell(label: "Lap pace", value: WatchFormat.pace(session.splitter.lapPaceSecPerKm), unit: "/km", size: 24, role: .live)
                        Rectangle().fill(Tokens.Watch.hairline).frame(width: 1)
                        MetricCell(label: "Last km", value: WatchFormat.pace(session.splitter.lastSplit?.durationSec), unit: lastKmDelta, size: 24, role: .live)
                            .padding(.leading, 6)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
                    HStack(spacing: 6) {
                        MetricCell(label: powerLabel, value: WatchFormat.whole(session.livePower), unit: "W", size: 18, colour: powerColour, role: .live)
                        MetricCell(label: "Elapsed", value: WatchFormat.clock(session.elapsed), unit: nil, size: 18, role: .live)
                        MetricCell(label: "\u{2665} HR", value: WatchFormat.whole(session.heartRate), unit: nil, size: 18, role: .live)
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

    /// The goal line: a sage check while the estimate is ahead of the goal, an amber arrow while it is behind.
    private var goalStatus: TargetStatus {
        let goal = WatchFormat.clock(session.race?.goalSec ?? 0)
        guard let delta = session.projection?.deltaSec else {
            return TargetStatus(symbol: nil, word: "Goal", detail: goal, colour: Tokens.Watch.label)
        }
        return delta <= 0
            ? TargetStatus(symbol: "checkmark", word: "Goal", detail: goal, colour: Tokens.Watch.inTarget)
            : TargetStatus(symbol: "arrow.down", word: "Goal", detail: goal, colour: Tokens.Watch.under)
    }

    private var deltaColour: Color {
        guard let delta = session.projection?.deltaSec else { return .white }
        return delta <= 0 ? Tokens.Watch.inTarget : Tokens.Watch.under
    }

    private var powerLabel: String {
        if let gap = session.podGapSeconds { return "Pod lost \(WatchFormat.clock(gap))" }
        guard let cap = session.race?.powerCapW else { return "Power" }
        return "Power ≤\(WatchNumber.text(cap))"
    }

    private var powerColour: Color {
        guard let cap = session.race?.powerCapW, let power = session.livePower else { return .white }
        return power > cap ? Tokens.Watch.over : .white
    }

    /// The last kilometer against the goal pace, such as `−2 s`.
    private var lastKmDelta: String? {
        guard let split = session.splitter.lastSplit, let race = session.race else { return nil }
        let delta = WatchNumber.whole(split.durationSec.rounded() - race.goalPaceSecPerKm.rounded()) ?? 0
        if delta == 0 { return "0 s" }
        return delta < 0 ? "\u{2212}\(-delta) s" : "+\(delta) s"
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
            MicroLabel("Marker snap", size: 11, colour: Tokens.Watch.action, role: .live)
            Text(text)
                .watchFont(.hero, size: 30)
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
        case let .snapped(kilometer): return "\(kilometer) km"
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
                        .watchFont(.text(.semibold), size: 13)
                        .foregroundStyle(Tokens.Watch.under)
                }
            }
            .padding(.horizontal, 4)
        }
    }
}

/// The battery chip of the live screens, such as `Watch 15%`, or `15%` when space is short.
private struct BatteryChip: View {
    let text: String
    var isShort = false
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "battery.25percent")
                .watchFont(.text(.semibold), size: 11, role: .live)
            Text(isShort ? text.split(separator: " ").last.map(String.init) ?? text : text)
                .watchFont(.text(.semibold), size: 13, role: .live)
        }
        .foregroundStyle(Tokens.Watch.under.dimmed(isDimmed))
        .lineLimit(1)
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(text)
    }
}

/// The offer to finish and save the run at a low battery. It does not block the live screen: the run goes on
/// until the runner taps it. A tap ends the run and saves it, the same as Finish.
private struct SaveNowPill: View {
    let battery: WatchBatteryStatus
    let save: () -> Void

    var body: some View {
        Button(action: save) {
            HStack(spacing: 6) {
                Image(systemName: "battery.0percent")
                    .watchFont(.text(.bold), size: 14, role: .live)
                Text("Finish and save")
                    .watchFont(.text(.bold), size: 16, role: .live)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            .foregroundStyle(Tokens.Watch.ground)
            .padding(.horizontal, 16)
            .frame(minHeight: Tokens.Watch.touchTarget)
            .background(Capsule().fill(Tokens.Watch.under))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .padding(.bottom, 2)
        .accessibilityLabel("Finish and save")
        .accessibilityHint(battery.percent.map { "The watch battery is at \($0)%." } ?? "The watch battery is low.")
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
                        .watchFont(.text(.heavy), size: 12)
                        .foregroundStyle(Tokens.Watch.under)
                    MicroLabel("Paused", size: 14, colour: Tokens.Watch.under)
                }
                if let reason = session.pauseReason {
                    ReasonBadge(text: reason == .auto ? "Auto-pause" : "Manual pause")
                }
                if !session.plan.steps.isEmpty {
                    WorkoutStrip(plan: session.plan, activeIndex: session.recorder.state.activeStepIndex, progress: nil)
                        .frame(height: 6)
                }
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline) {
                        time
                        Spacer(minLength: 2)
                        VStack(alignment: .trailing, spacing: 0) { distance }
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        time
                        VStack(alignment: .leading, spacing: 0) { distance }
                    }
                }
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 10) { averages }
                    VStack(alignment: .leading, spacing: 0) { averages }
                }
                .watchFont(.number, size: 15)
                .foregroundStyle(Tokens.Watch.label)
                .lineLimit(1)
                Button {
                    session.resume()
                } label: {
                    Label("Resume", systemImage: "play.fill")
                }
                .buttonStyle(WatchButtonStyle(.primary))
                .padding(.top, 6)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 10) { endButtons }
                    VStack(spacing: 8) { endButtons }
                }
                .padding(.top, 18)
            }
            .padding(.horizontal, 4)
        }
    }

    private var time: some View {
        Text(WatchFormat.clock(session.elapsed))
            .watchFont(.hero, size: 40)
            .foregroundStyle(.white)
    }

    @ViewBuilder private var distance: some View {
        Text(WatchFormat.kilometers(session.distance))
            .watchFont(.number, size: 24, role: .live)
            .foregroundStyle(.white)
        MicroLabel("Km", size: 10, role: .live)
    }

    @ViewBuilder private var averages: some View {
        Text("Avg \(averagePace) /km")
        Text("\(WatchFormat.whole(session.averagePower)) W")
    }

    @ViewBuilder private var endButtons: some View {
        Button {
            Task { await session.end() }
        } label: {
            Label("Finish", systemImage: "stop.fill")
        }
        .buttonStyle(WatchButtonStyle(.secondary))
        Button("Discard", action: discard)
            .buttonStyle(WatchButtonStyle(.outline))
    }

    private var averagePace: String {
        session.distance >= 10 ? WatchFormat.pace(session.elapsed / session.distance * 1000) : "--:--"
    }
}

/// The badge that names why the run paused.
private struct ReasonBadge: View {
    let text: String

    var body: some View {
        MicroLabel(text, size: 10, colour: Tokens.Watch.under)
            .padding(.horizontal, 6)
            .padding(.vertical, 3)
            .overlay(Capsule().strokeBorder(Tokens.Watch.under, lineWidth: 1))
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
                MicroLabel("Paused", size: 13)
                MicroLabel("Discard run?", size: 14, colour: Tokens.Watch.over)
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline) {
                        distance
                        Spacer(minLength: 2)
                        time
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        distance
                        time
                    }
                }
                .lineLimit(1)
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

    private var distance: some View {
        HStack(alignment: .firstTextBaseline, spacing: 2) {
            Text(WatchFormat.kilometers(session.distance))
                .watchFont(.hero, size: 40)
                .foregroundStyle(.white)
            Text("km")
                .watchFont(.text(.medium), size: 14)
                .foregroundStyle(Tokens.Watch.label)
        }
    }

    private var time: some View {
        VStack(alignment: .trailing, spacing: 0) {
            Text(WatchFormat.clock(session.elapsed))
                .watchFont(.number, size: 20)
                .foregroundStyle(.white)
            MicroLabel("Time", size: 10)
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
                        .watchFont(.text(.heavy), size: 12)
                    MicroLabel(queued ? "Run saved" : "Not saved", size: 14, colour: queued ? Tokens.Watch.inTarget : Tokens.Watch.over)
                }
                .foregroundStyle(queued ? Tokens.Watch.inTarget : Tokens.Watch.over)
                MicroLabel(session.plan.name, size: 11)
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline) {
                        distance(totals)
                        Spacer(minLength: 2)
                        time(totals)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        distance(totals)
                        time(totals)
                    }
                }
                .lineLimit(1)
                if !session.plan.steps.isEmpty {
                    WorkoutStrip(plan: session.plan, activeIndex: nil, progress: nil)
                        .frame(height: 7)
                }
                if let share = totals?.inTargetShare {
                    HStack(spacing: 3) {
                        Image(systemName: "checkmark")
                            .watchFont(.text(.heavy), size: 10)
                        Text("\(WatchNumber.text(share * 100))% in target")
                            .watchFont(.text(.bold), size: 13)
                    }
                    .foregroundStyle(Tokens.Watch.inTarget)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(Capsule().fill(Tokens.Watch.inTarget.opacity(0.14)))
                }
                if session.totalPowerGapSeconds > 0 {
                    Text("Power gap \(WatchFormat.clock(session.totalPowerGapSeconds))")
                        .watchFont(.text(.semibold), size: 14)
                        .foregroundStyle(Tokens.Watch.label)
                }
                if !reps.isEmpty {
                    Button {
                        showLaps.toggle()
                    } label: {
                        HStack {
                            MicroLabel(showLaps ? "Totals" : "\(reps.count) rep laps", size: 12)
                            Spacer()
                            Image(systemName: showLaps ? "chevron.up" : "arrow.right")
                                .watchFont(.text(.bold), size: 12)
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
                    SaveLine(done: queued, text: queued ? "Queued for upload" : "Recording not saved")
                    SaveLine(done: healthSaved, text: healthSaved ? "In Apple Health" : "Not in Apple Health")
                }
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

    private func distance(_ totals: RunTotals?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 2) {
            Text(WatchFormat.kilometers(totals?.distanceM ?? session.distance))
                .watchFont(.hero, size: 44)
                .foregroundStyle(.white)
            Text("km")
                .watchFont(.text(.medium), size: 14)
                .foregroundStyle(Tokens.Watch.label)
        }
    }

    private func time(_ totals: RunTotals?) -> some View {
        VStack(alignment: .trailing, spacing: 0) {
            Text(WatchFormat.clock(totals?.movingSec ?? session.elapsed))
                .watchFont(.number, size: 22)
                .foregroundStyle(.white)
            MicroLabel("Time", size: 10)
        }
    }
}

/// One line of the save state: a check mark and the state, or the failure in pink.
private struct SaveLine: View {
    let done: Bool
    let text: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: done ? "checkmark" : "xmark")
                .watchFont(.text(.heavy), size: 11)
                .foregroundStyle(done ? Tokens.Watch.inTarget : Tokens.Watch.over)
            Text(text)
                .watchFont(.text(.regular), size: 14)
                .foregroundStyle(done ? .white : Tokens.Watch.over)
        }
        .accessibilityElement(children: .combine)
    }
}

/// The 2 by 2 grid of averages after the finish. The columns stack at a large text size.
private struct TotalsGrid: View {
    let totals: RunTotals?

    var body: some View {
        VStack(spacing: 4) {
            Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
            WatchColumns(count: 2) {
                MetricCell(label: "Avg pace", value: WatchFormat.pace(totals?.averagePaceSecPerKm), unit: "/km", size: 22)
                MetricCell(label: "Avg power", value: WatchFormat.whole(totals?.averagePowerW), unit: "W", size: 22)
            }
            Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
            WatchColumns(count: 2) {
                MetricCell(label: "Avg HR", value: WatchFormat.whole(totals?.averageHeartRateBpm), unit: "bpm", size: 22)
                MetricCell(label: "Cadence", value: WatchFormat.whole(totals?.averageCadenceSpm), unit: "spm", size: 22)
            }
        }
    }
}

/// The work steps of the run: the average power, the pace and the zone of each rep, in aligned columns.
///
/// At a large text size each rep becomes a block: the rep on one line, its power and pace with units under it.
private struct RepLaps: View {
    let reps: [WatchStepSummary]
    @Environment(\.dynamicTypeSize) private var textSize
    @ScaledMetric(relativeTo: .caption2) private var place: CGFloat = 34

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
        let stacked = WatchTypeScale.stacksColumns(textSizeStep: textSize.step, columnCount: 3)
        VStack(spacing: 0) {
            if !stacked {
                HStack(spacing: 6) {
                    MicroLabel("Rep", size: 11).frame(width: place, alignment: .leading)
                    MicroLabel("W", size: 11).frame(maxWidth: .infinity, alignment: .trailing)
                    MicroLabel("/km", size: 11).frame(maxWidth: .infinity, alignment: .trailing)
                    Color.clear.frame(width: Self.mark, height: 1)
                }
                .accessibilityHidden(true)
            }
            ForEach(Array(reps.enumerated()), id: \.offset) { index, rep in
                Group {
                    if stacked {
                        stackedRow(index: index, rep: rep)
                    } else {
                        row(index: index, rep: rep)
                    }
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(spoken(index: index, rep: rep))
                Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
            }
        }
    }

    private func row(index: Int, rep: WatchStepSummary) -> some View {
        HStack(spacing: 6) {
            MicroLabel("\(index + 1)", size: 12)
                .frame(width: place, alignment: .leading)
            Text(WatchFormat.whole(rep.actualAvgPowerW))
                .watchFont(.number, size: 17)
                .foregroundStyle(rep.powerZone == .none ? .white : zoneColour(rep.powerZone))
                .frame(maxWidth: .infinity, alignment: .trailing)
            Text(WatchFormat.pace(rep.averagePaceSecPerKm))
                .watchFont(.number, size: 17)
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity, alignment: .trailing)
            zoneMark(rep)
                .frame(width: Self.mark, alignment: .trailing)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        .frame(minHeight: 30)
    }

    private func stackedRow(index: Int, rep: WatchStepSummary) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                MicroLabel("Rep \(index + 1)", size: 12)
                Spacer(minLength: 4)
                zoneMark(rep)
            }
            Text("\(WatchFormat.whole(rep.actualAvgPowerW)) W")
                .watchFont(.number, size: 17)
                .foregroundStyle(rep.powerZone == .none ? .white : zoneColour(rep.powerZone))
            Text("\(WatchFormat.pace(rep.averagePaceSecPerKm)) /km")
                .watchFont(.number, size: 17)
                .foregroundStyle(.white)
        }
        .padding(.vertical, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func zoneMark(_ rep: WatchStepSummary) -> some View {
        Image(systemName: rep.powerZone == .inTarget ? "checkmark" : "minus")
            .watchFont(.text(.heavy), size: 10)
            .foregroundStyle(rep.powerZone == .inTarget ? Tokens.Watch.inTarget : Tokens.Watch.label.opacity(0.5))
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
                    .watchFont(.text(.semibold), size: 22)
                    .foregroundStyle(Tokens.Watch.over)
                Text(WatchFormat.kilometers(session.distance) + " km")
                    .watchFont(.hero, size: 30)
                    .foregroundStyle(.white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                Text(WatchFormat.clock(session.elapsed))
                    .watchFont(.number, size: 17)
                    .foregroundStyle(Tokens.Watch.label)
                Text(message)
                    .watchFont(.text(.semibold), size: 14)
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
