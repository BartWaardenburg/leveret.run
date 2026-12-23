import LeveretCore
import SwiftUI
import WatchKit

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
                                pace: session.display.paceText(speed: session.speed),
                                power: session.display.powerText(session.livePower),
                                distanceM: session.distance,
                                display: session.display
                            ),
                            crown: $routeZoom
                        )
                        .overlay(alignment: .bottom) {
                            if let card = session.completedCard {
                                CompletedStepCard(summary: card, plan: session.plan, display: session.display)
                                    .padding(.horizontal, 6)
                            }
                        }
                        .overlay(alignment: .bottom) { saveNow }
                        .tag(2)
                    }
                }
                .tabViewStyle(.page)
                // The controls page stays free, so a step change never takes a press on Pause or on Finish.
                if page != 0, let change = session.stepSignal {
                    StepSignalView(session: session, change: change)
                }
            case .paused:
                if confirmDiscard {
                    HoldToDiscardView(session: session) { confirmDiscard = false }
                } else {
                    PausedView(session: session) { confirmDiscard = true }
                }
            case let .ended(healthSaved):
                RunSavedView(session: session, recording: session.savedRecording, healthSaved: healthSaved, close: close)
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

/// The text for a run that a crash would lose, because the disk refuses its journal.
private let noBackupText = "Storage full, no backup"

// MARK: - Pre-run

/// The armed pre-run screen: the workout, three equal sensor checks, the power lock, the auto-pause and
/// Water Lock summary, and the start at the bottom.
private struct ReadyView: View {
    let session: RunSession
    @State private var setsGoal = false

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
                if session.race != nil {
                    Button { setsGoal = true } label: { goalRow }
                        .buttonStyle(.plain)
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
                Button("Cancel") { session.cancel() }
                    .buttonStyle(WatchButtonStyle(.secondary))
                    .padding(.top, 8)
            }
            .padding(.horizontal, 4)
        }
        .safeAreaInset(edge: .bottom, spacing: 4) {
            VStack(spacing: 4) {
                // Next to the start, so every case size shows them without a scroll.
                ForEach(warnings, id: \.self) { warning in
                    Text(warning)
                        .watchFont(.text(.semibold), size: 13)
                        .foregroundStyle(Tokens.Watch.under)
                        .fixedSize(horizontal: false, vertical: true)
                }
                startButton
            }
            .frame(maxWidth: .infinity)
            .padding(.top, 2)
            .background(Tokens.Watch.ground)
        }
        // The capsule fits the round corners, so it can use the bottom margin of the screen.
        .ignoresSafeArea(edges: .bottom)
        .coversClockRow()
        .sheet(isPresented: $setsGoal) { RaceGoalView(store: session.goalStore) }
    }

    private var warnings: [String] {
        [session.isUnprotected ? noBackupText : nil, session.targetCheck.warning].compactMap { $0 }
    }

    /// The start stays at the bottom of the screen, so it never scrolls away on a small case.
    /// While a sensor searches, the same button starts without it.
    private var startButton: some View {
        Button {
            Task { await session.start() }
        } label: {
            if session.allLocked {
                HStack(spacing: 8) {
                    if hasActionButton, !actionButtonIsRight { actionArrow("arrow.left") }
                    VStack(spacing: 0) {
                        if hasActionButton { MicroLabel("Action button", size: 10, colour: .white) }
                        Text("Start").watchFont(.text(.heavy), size: 19)
                    }
                    .frame(maxWidth: .infinity)
                    if hasActionButton, actionButtonIsRight { actionArrow("arrow.right") }
                }
            } else {
                VStack(spacing: 0) {
                    Text("Start anyway")
                    if waitsForPod { MicroLabel("Watch power", size: 10) }
                }
            }
        }
        .buttonStyle(WatchButtonStyle(session.allLocked ? .action : .secondary, minHeight: Tokens.Watch.primaryTarget))
        .padding(.horizontal, 4)
        .padding(.bottom, 6)
        .accessibilityLabel(session.allLocked ? "Start" : "Start anyway")
    }

    private func actionArrow(_ symbol: String) -> some View {
        Image(systemName: symbol).watchFont(.text(.bold), size: 18)
    }

    private var hasActionButton: Bool {
        let screen = WKInterfaceDevice.current().screenBounds
        return WatchHardware.hasActionButton(screenWidth: screen.width, screenHeight: screen.height)
    }

    /// The Action button is on the side without the Digital Crown.
    private var actionButtonIsRight: Bool { WKInterfaceDevice.current().crownOrientation == .left }

    private var name: some View {
        Text(session.plan.name)
            .watchFont(.text(.bold), size: 20)
            .foregroundStyle(.white)
            .lineLimit(2)
            .minimumScaleFactor(0.8)
    }

    @ViewBuilder private var minutes: some View {
        if let planned = session.plan.plannedText(in: session.display) {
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

    /// The goal time and the power cap of a race. A tap opens the screen that sets them.
    private var goalRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            MicroLabel("Goal", size: 11)
            Spacer(minLength: 2)
            Text(session.goalSec.map(WatchFormat.clock) ?? "Set goal")
                .watchFont(.number, size: 17)
                .foregroundStyle(session.goalSec == nil ? Tokens.Watch.inTarget : .white)
            if let cap = session.goalStore.race.powerCapW {
                Text("≤\(WatchNumber.text(cap)) W")
                    .watchFont(.number, size: 14)
                    .foregroundStyle(Tokens.Watch.label)
            }
            Image(systemName: "chevron.right")
                .watchFont(.text(.bold), size: 11)
                .foregroundStyle(Tokens.Watch.label)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .frame(maxWidth: .infinity, minHeight: Tokens.Watch.touchTarget)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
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
/// The top rows keep the active step live: its name, the strip, the value of its target and the time left.
/// A step without a target shows the power.
/// A new step fills the screen for 3 seconds (``StepSignalView``). A lap and the last step show a card over the
/// lower rows for 4 seconds.
/// On the always-on screen every element keeps its coordinates: only the luminance changes.
/// The text grows only a little with the text size, and never more than the height of the case takes.
private struct LiveRunView: View {
    let session: RunSession
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        LiveTextFit { rows }
            .padding(.horizontal, 6)
            .frame(maxHeight: .infinity, alignment: .top)
    }

    private var rows: some View {
        VStack(alignment: .leading, spacing: 4) {
            DoubleTapTarget(session: session) {
                HStack(spacing: 8) {
                    MicroLabel(stepTitle, size: 13, colour: Tokens.Watch.label.dimmed(isDimmed), role: .live)
                    if session.isUnprotected {
                        MicroLabel("No backup", size: 10, colour: Tokens.Watch.under.dimmed(isDimmed), role: .live)
                            .fixedSize()
                    }
                }
            }
            .padding(.trailing, 44)
            WorkoutStrip(plan: session.plan, activeIndex: session.recorder.state.activeStepIndex, progress: stepProgress)
                .frame(height: 7)
                .opacity(session.plan.steps.isEmpty ? 0 : 1)
            MainNumberRow(
                main: session.display.text(liveValue, of: session.mainMeasure),
                // The row under it shows the unit of a pace, so a pace of five characters stays large.
                unit: session.mainMeasure == .pace ? nil : session.display.unitText(of: session.mainMeasure),
                colour: zone == .none ? .white : zoneColour(zone),
                side: remaining.value,
                sideLabel: remaining.label
            )
            .accessibilityValue(zoneLabel)
            // The line of the main number has empty space above the digits. The lower rows need it on a small case.
            .padding(.top, -6)
            TargetRow(status: status, target: session.activeStep?.target ?? .none, value: liveValue, chip: session.battery.chipText)
                .frame(minHeight: 16)
            ZStack(alignment: .top) {
                LowerMetricRows(session: session)
                    .opacity(session.completedCard == nil ? 1 : 0)
                if let card = session.completedCard {
                    CompletedStepCard(summary: card, plan: session.plan, display: session.display)
                        .transition(isDimmed ? .identity : .opacity)
                }
            }
            .animation(isDimmed ? nil : .easeInOut(duration: 0.2), value: session.completedCard)
        }
    }

    private var zone: TargetZoneStatus {
        session.activeStep?.target.zone(of: liveValue) ?? .none
    }

    private var liveValue: Double? { session.liveValue(of: session.mainMeasure) }

    /// The title of the active step or of the open lap. See ``RunPlan/stepTitle(_:)``.
    private var stepTitle: String {
        if let lap = session.recorder.openLap { return "Lap \(lap.number)" }
        guard let index = session.recorder.state.activeStepIndex else {
            return session.plan.kind == .free ? "Open run" : session.plan.name
        }
        return session.plan.stepTitle(index)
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

    /// The time or the distance left in the step, or the time of an open step or lap. The label holds the unit of a distance.
    private var remaining: (value: String, label: String) {
        switch session.recorder.state.remaining {
        case let .seconds(value): return (WatchFormat.countdown(value), "Left")
        case let .meters(value):
            let left = session.display.stepDistance(value)
            return (left.value, "\(left.unit) left")
        case .open: return (WatchFormat.clock(session.elapsed - session.recorder.state.stepStartElapsedSec), "Lap")
        case nil:
            let lap = session.recorder.openLap
            return (WatchFormat.clock(session.elapsed - Double(lap?.startedAtSec ?? 0)), lap == nil ? "Time" : "Lap")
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
        if session.mainMeasure == .power, let gap = session.podGapSeconds {
            return TargetStatus(symbol: nil, word: nil, detail: "Pod lost \(WatchFormat.clock(gap))", colour: Tokens.Watch.label)
        }
        guard let step = session.activeStep else {
            let detail = session.plan.kind == .free ? "Avg \(session.display.powerText(session.averagePower)) \(session.display.powerUnit)" : ""
            return TargetStatus(symbol: nil, word: nil, detail: detail, colour: Tokens.Watch.label)
        }
        guard let target = session.display.targetText(step.target) else {
            return TargetStatus(symbol: nil, word: nil, detail: "No target", colour: Tokens.Watch.label)
        }
        return .target(zone, detail: target)
    }
}

/// The main number of the live screen, its unit, and the time or the distance left at the trailing edge.
///
/// The row takes the first pair of ``WatchTypeScale/mainRowSizes`` that fits, so a digit never drops. It keeps the
/// height of the largest number, so the rows under it stay in place when the number gets smaller.
private struct MainNumberRow: View {
    let main: String
    let unit: String?
    let colour: Color
    let side: String
    let sideLabel: String
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            Text("0").watchFont(.hero, size: WatchTypeScale.mainRowSizes[0].main)
                .frame(width: 0)
                .hidden()
            ViewThatFits(in: .horizontal) {
                ForEach(Array(WatchTypeScale.mainRowSizes.enumerated()), id: \.offset) { _, sizes in
                    row(main: sizes.main, side: sizes.side)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func row(main mainSize: Double, side sideSize: Double) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 2) {
            Text(main)
                .watchFont(.hero, size: mainSize)
                .foregroundStyle(colour.dimmed(isDimmed))
                .contentTransition(.identity)
            if let unit {
                Text(unit)
                    .watchFont(.micro, size: 16, role: .live)
                    .foregroundStyle(Tokens.Watch.label.dimmed(isDimmed))
            }
            Spacer(minLength: 2)
            VStack(alignment: .trailing, spacing: 0) {
                Text(side)
                    .watchFont(.number, size: sideSize, role: .live)
                    .foregroundStyle(Color.white.dimmed(isDimmed))
                    .contentTransition(.identity)
                MicroLabel(sideLabel, size: 10, colour: Tokens.Watch.label.dimmed(isDimmed), role: .live)
            }
        }
        .lineLimit(1)
    }
}

/// Gives the double tap of the hand the primary action of the run: the lap, or the marker of a race.
///
/// The system needs a button on the visible page for the gesture. A touch on this one does nothing, so rain or
/// a sleeve never ends a step.
private struct DoubleTapTarget<Content: View>: View {
    let session: RunSession
    @ViewBuilder let content: () -> Content

    var body: some View {
        Button { session.primaryAction() } label: { content() }
            .buttonStyle(.plain)
            .handGestureShortcut(.primaryAction)
            .allowsHitTesting(false)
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

    /// The target with the zone of the live value, such as `Under` and `285–300 W`. Without a value it has no word.
    static func target(_ zone: TargetZoneStatus, detail target: String) -> TargetStatus {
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
    /// The live value in the unit of the target.
    let value: Double?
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
            // A long text without a target can still shrink.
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
            } else if let laneWidth, target.measure != nil {
                TargetLane(position: target.lanePosition(of: value))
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
/// The power takes the cell of the value that is the main number.
private struct LowerMetricRows: View {
    let session: RunSession

    private var display: WatchDisplay { session.display }

    private func power(size: CGFloat) -> some View {
        MetricCell(
            label: session.podGapSeconds.map { "Pod lost \(WatchFormat.clock($0))" } ?? "Power",
            value: display.powerText(session.livePower), unit: display.shortPowerUnit, size: size, role: .live
        )
    }

    /// The pace of the open lap after a press in a run without steps, or else of the open kilometer or mile.
    private var lapPace: Double? {
        guard let lap = session.recorder.openLap else { return session.splitter.lapPaceSecPerKm }
        return lap.paceSecPerKm(elapsedSec: session.elapsed, distanceM: session.distance)
    }

    var body: some View {
        VStack(spacing: 4) {
            Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
            HStack(spacing: 0) {
                MetricCell(label: "Lap pace", value: display.paceText(lapPace), unit: display.unit.paceSymbol, size: 24, role: .live)
                Rectangle().fill(Tokens.Watch.hairline).frame(width: 1)
                Group {
                    if session.mainMeasure == .pace {
                        power(size: 24)
                    } else {
                        MetricCell(label: "Pace", value: display.paceText(speed: session.speed), unit: display.unit.paceSymbol, size: 24, role: .live)
                    }
                }
                .padding(.leading, 6)
            }
            .fixedSize(horizontal: false, vertical: true)
            Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
            HStack(spacing: 6) {
                MetricCell(label: "Dist", labelUnit: display.unit.symbol, value: display.distanceText(session.distance), unit: nil, size: 18, role: .live)
                if session.mainMeasure == .heartRate {
                    power(size: 18)
                } else {
                    MetricCell(label: "\u{2665} HR", value: WatchFormat.whole(session.liveHeartRate), unit: nil, size: 18, role: .live)
                }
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

/// A short bar with the target band in the middle third and a tick at the place of the live value.
private struct TargetLane: View {
    /// The place of the tick from 0 to 1, or `nil` without a live value.
    let position: Double?
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        GeometryReader { geometry in
            let width = geometry.size.width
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

/// The compact card of the step that just ended: the average of its target value, the two other averages, and
/// the zone against its target. A bar shows the 4 seconds of the card.
private struct CompletedStepCard: View {
    let summary: WatchStepSummary
    let plan: RunPlan
    let display: WatchDisplay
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
                    Text(display.text(summary.average(of: measure), of: measure))
                        .watchFont(.hero, size: 36)
                        .foregroundStyle(colour)
                    Text(display.unitText(of: measure))
                        .watchFont(.micro, size: 13, role: .live)
                        .foregroundStyle(colour)
                }
                Spacer(minLength: 2)
                VStack(alignment: .trailing, spacing: 0) {
                    ForEach([StepMeasure.power, .pace, .heartRate].filter { $0 != measure }, id: \.self) { other in
                        Text("\(display.text(summary.average(of: other), of: other)) \(display.unitText(of: other))")
                    }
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

    private var measure: StepMeasure { summary.target.measure ?? .power }

    private var title: String { plan.steps.isEmpty ? summary.name : plan.stepTitle(summary.stepIndex) }

    private var zoneText: String {
        switch summary.zone {
        case .under: return "Under"
        case .inTarget: return "In target"
        case .over: return "Over"
        case .none: return ""
        }
    }

    private var colour: Color {
        let base = summary.zone == .none ? Tokens.Watch.label : zoneColour(summary.zone)
        return base.dimmed(isDimmed)
    }
}

// MARK: - Race

/// The live screen of the half marathon race: the finish time at the present pace, the gap to the
/// goal, the course bar with the fuel marks, the lap pace, the last kilometer or mile and the power cap.
/// Without a goal it shows no gap.
private struct RaceLiveView: View {
    let session: RunSession
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        LiveTextFit { rows }
            .padding(.horizontal, 6)
            .frame(maxHeight: .infinity, alignment: .top)
    }

    private var rows: some View {
        let projection = session.projection
        let display = session.display
        return VStack(alignment: .leading, spacing: 4) {
            DoubleTapTarget(session: session) {
                HStack(spacing: 8) {
                    MicroLabel(
                        "\(display.distanceText(projection?.distanceM ?? 0, decimals: 1)) \(display.unit.symbol)",
                        size: 12,
                        colour: Tokens.Watch.label.dimmed(isDimmed),
                        role: .live
                    )
                    MicroLabel(
                        "\(display.distanceText(projection?.remainingM ?? 0, decimals: 1)) left",
                        size: 12,
                        colour: Tokens.Watch.label.dimmed(isDimmed),
                        role: .live
                    )
                }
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
                    if let delta = projection?.deltaSec, let standing = projection?.standing {
                        if standing != .onGoal {
                            Text(WatchFormat.signedClock(delta))
                                .watchFont(.number, size: 18, role: .live)
                                .foregroundStyle(standingColour.dimmed(isDimmed))
                        }
                        MicroLabel(standingWord(standing), size: 9, colour: Tokens.Watch.label.dimmed(isDimmed), role: .live)
                    }
                }
                Text(projection?.etaSec.map(WatchFormat.clock) ?? "--:--")
                    .watchFont(.hero, size: 42)
                    .foregroundStyle(standingColour.dimmed(isDimmed))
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
                        MetricCell(label: "Lap pace", value: display.paceText(session.splitter.lapPaceSecPerKm), unit: display.unit.paceSymbol, size: 24, role: .live)
                        Rectangle().fill(Tokens.Watch.hairline).frame(width: 1)
                        MetricCell(label: "Last \(display.unit.symbol)", value: session.splitter.lastSplit.map { WatchFormat.clock($0.durationSec.rounded()) } ?? "--:--", unit: splitDelta, size: 24, role: .live)
                            .padding(.leading, 6)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
                    HStack(spacing: 6) {
                        MetricCell(label: powerLabel, value: display.powerText(session.livePower), unit: display.shortPowerUnit, size: 18, colour: powerColour, role: .live)
                        MetricCell(label: "Elapsed", value: WatchFormat.clock(session.elapsed), unit: nil, size: 18, role: .live)
                        MetricCell(label: "\u{2665} HR", value: WatchFormat.whole(session.liveHeartRate), unit: nil, size: 18, role: .live)
                    }
                }
                .opacity(session.markerFlash == nil ? 1 : 0)
                if let flash = session.markerFlash {
                    MarkerFlashCard(flash: flash, unit: display.unit.symbol)
                }
            }
        }
    }

    /// The goal line: a sage check on or ahead of the goal, an amber arrow behind it, no mark before the projection.
    private var goalStatus: TargetStatus {
        guard let goalSec = session.race?.goalSec else {
            return TargetStatus(symbol: nil, word: nil, detail: "No goal", colour: Tokens.Watch.label)
        }
        let goal = WatchFormat.clock(goalSec)
        switch session.projection?.standing {
        case nil: return TargetStatus(symbol: nil, word: "Goal", detail: goal, colour: Tokens.Watch.label)
        case .ahead, .onGoal: return TargetStatus(symbol: "checkmark", word: "Goal", detail: goal, colour: Tokens.Watch.inTarget)
        case .behind: return TargetStatus(symbol: "arrow.down", word: "Goal", detail: goal, colour: Tokens.Watch.under)
        }
    }

    private func standingWord(_ standing: RaceProjection.Standing) -> String {
        switch standing {
        case .ahead: return "Ahead"
        case .onGoal: return "On goal"
        case .behind: return "Behind"
        }
    }

    private var standingColour: Color {
        switch session.projection?.standing {
        case nil: return .white
        case .ahead, .onGoal: return Tokens.Watch.inTarget
        case .behind: return Tokens.Watch.under
        }
    }

    private var powerLabel: String {
        if let gap = session.podGapSeconds { return "Pod lost \(WatchFormat.clock(gap))" }
        guard let cap = session.race?.powerCapW else { return "Power" }
        return "Power ≤\(session.display.powerText(cap))"
    }

    private var powerColour: Color {
        guard let cap = session.race?.powerCapW, let power = session.livePower else { return .white }
        return power > cap ? Tokens.Watch.over : .white
    }

    /// The last kilometer or mile against the goal pace, such as `−2 s`, or `nil` without a goal.
    private var splitDelta: String? {
        guard let split = session.splitter.lastSplit, let goalPace = session.race?.goalPaceSecPerKm else { return nil }
        let goal = goalPace * session.display.unit.meters / 1000
        let delta = WatchNumber.whole(split.durationSec.rounded() - goal.rounded()) ?? 0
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

/// The flash after a press at a course marker: the kilometer or mile that the distance snapped to, or no marker.
private struct MarkerFlashCard: View {
    let flash: RunSession.MarkerFlash
    let unit: String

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
        case let .snapped(marker): return "\(marker) \(unit)"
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
                        Label(session.display.unit == .km ? "Km marker" : "Mile marker", systemImage: "flag.fill")
                    }
                    .buttonStyle(WatchButtonStyle(.action))
                    .handGestureShortcut(.primaryAction)
                } else if session.canLap {
                    Button {
                        session.lap()
                        back()
                    } label: {
                        Label("Lap", systemImage: "arrow.triangle.2.circlepath")
                    }
                    .buttonStyle(WatchButtonStyle(.secondary))
                    .handGestureShortcut(.primaryAction)
                }
                HoldToFinishButton(session: session)
                    .padding(.top, 8)
                if session.isUnprotected {
                    Text(noBackupText)
                        .watchFont(.text(.semibold), size: 13)
                        .foregroundStyle(Tokens.Watch.under)
                }
                if let lowPower = session.battery.lowPowerText {
                    Text(lowPower)
                        .watchFont(.text(.semibold), size: 13)
                        .foregroundStyle(Tokens.Watch.under)
                }
            }
            .padding(.horizontal, 4)
        }
        .coversClockRow()
    }
}

/// Ends and saves the run after a hold of 1 second. A tap does nothing, so a touch by accident never ends a run.
private struct HoldToFinishButton: View {
    let session: RunSession

    var body: some View {
        HoldToConfirmButton(
            title: "Hold to finish", holdSeconds: HoldToConfirmButton.finishSeconds, fill: Tokens.Watch.raised,
            accessibilityHint: "Ends the run and saves it."
        ) {
            Task { await session.end() }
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
/// until the runner holds it for 1 second, the same as on the controls page.
private struct SaveNowPill: View {
    let battery: WatchBatteryStatus
    let save: () -> Void

    var body: some View {
        HoldToConfirmButton(
            title: "Hold to finish", holdSeconds: HoldToConfirmButton.finishSeconds, fill: Tokens.Watch.under,
            ink: Tokens.Watch.ground,
            accessibilityHint: battery.percent.map { "The watch battery is at \($0)%." } ?? "The watch battery is low.",
            action: save
        )
        .padding(.horizontal, 6)
        .padding(.bottom, 2)
    }
}

// MARK: - Paused

/// The paused screen: the reason badge, the strip, the time and distance, and the actions.
/// Resume sits apart from Finish and Discard. Finish needs a hold, and Discard opens its own confirmation.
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
                HoldToFinishButton(session: session)
                    .padding(.top, 18)
                Button("Discard", action: discard)
                    .buttonStyle(WatchButtonStyle(.outline))
            }
            .padding(.horizontal, 4)
        }
        .coversClockRow()
    }

    private var time: some View {
        Text(WatchFormat.clock(session.elapsed))
            .watchFont(.hero, size: 40)
            .foregroundStyle(.white)
    }

    @ViewBuilder private var distance: some View {
        Text(session.display.distanceText(session.distance))
            .watchFont(.number, size: 24, role: .live)
            .foregroundStyle(.white)
        MicroLabel(session.display.unit.symbol, size: 10, role: .live)
    }

    @ViewBuilder private var averages: some View {
        Text("Avg \(session.display.paceText(averagePace)) \(session.display.unit.paceSymbol)")
        Text("\(session.display.powerText(session.averagePower)) \(session.display.powerUnit)")
    }

    private var averagePace: Double? {
        session.distance >= 10 ? session.elapsed / session.distance * 1000 : nil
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
                        time()
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        distance
                        time(alignment: .leading)
                    }
                }
                .lineLimit(1)
                HoldToConfirmButton(
                    title: "Hold 2 s to discard",
                    holdSeconds: HoldToConfirmButton.discardSeconds,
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
        .coversClockRow()
    }

    private var distance: some View {
        HStack(alignment: .firstTextBaseline, spacing: 2) {
            Text(session.display.distanceText(session.distance))
                .watchFont(.hero, size: 40)
                .foregroundStyle(.white)
            Text(session.display.unit.symbol)
                .watchFont(.text(.medium), size: 14)
                .foregroundStyle(Tokens.Watch.label)
        }
    }

    private func time(alignment: HorizontalAlignment = .trailing) -> some View {
        VStack(alignment: alignment, spacing: 0) {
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
    /// The state of the recording, or `nil` when the queue refused it.
    let recording: WatchModel.RecordingState?
    let healthSaved: Bool
    let close: () -> Void
    @State private var showLaps = false

    var body: some View {
        let totals = session.totals
        let queued = recording != nil && recording != .held
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 4) {
                    Image(systemName: queued ? "checkmark" : "exclamationmark.circle")
                        .watchFont(.text(.heavy), size: 12)
                    MicroLabel(queued ? "Run saved" : recording == nil ? "Not saved" : "Not saved yet", size: 14, colour: queued ? Tokens.Watch.inTarget : Tokens.Watch.over)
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
                        time(totals, alignment: .leading)
                    }
                }
                .lineLimit(1)
                if !session.plan.steps.isEmpty {
                    WorkoutStrip(plan: session.plan, activeIndex: nil, progress: nil)
                        .frame(height: 7)
                }
                if let share = totals?.inTargetShare {
                    // Below half of the time in target, a check mark and its colour would praise a miss.
                    let isMostlyIn = share >= 0.5
                    let colour = isMostlyIn ? Tokens.Watch.inTarget : Tokens.Watch.label
                    HStack(spacing: 3) {
                        if isMostlyIn {
                            Image(systemName: "checkmark")
                                .watchFont(.text(.heavy), size: 10)
                        }
                        Text("\(WatchNumber.text(share * 100))% in target")
                            .watchFont(.text(.bold), size: 13)
                    }
                    .foregroundStyle(colour)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(Capsule().fill(colour.opacity(0.14)))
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
                            MicroLabel(showLaps ? "Totals" : "\(reps.count) \(hasSteps ? "rep " : "")\(reps.count == 1 ? "lap" : "laps")", size: 12)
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
                    RepLaps(reps: reps, name: hasSteps ? "Rep" : "Lap", display: session.display)
                } else {
                    TotalsGrid(totals: totals, display: session.display)
                }
                VStack(alignment: .leading, spacing: 2) {
                    SaveLine(state: recordingLine.state, text: recordingLine.text)
                    SaveLine(state: healthSaved ? .done : .failed, text: healthSaved ? "In Apple Health" : "Not in Apple Health")
                }
                Button("Done", action: close)
                    .buttonStyle(WatchButtonStyle(.primary))
                    .padding(.top, 6)
            }
            .padding(.horizontal, 4)
        }
        .coversClockRow()
    }

    /// The way of the recording to the server.
    private var recordingLine: (state: SaveLine.State, text: String) {
        switch recording {
        case nil: return (.failed, "Recording not saved")
        case .held: return (.waiting, "Storage full")
        case .sent: return (.done, "Sent")
        case .queued(.uploading): return (.waiting, "Uploading")
        case .queued(.viaPhone): return (.waiting, "Waiting for iPhone")
        case .queued(.waiting), .queued(.serverError), .queued(.noConnection): return (.waiting, "Waiting for upload")
        case let .queued(.refused(message)): return (.failed, message)
        }
    }

    private var hasSteps: Bool { !session.plan.steps.isEmpty }

    private var reps: [WatchStepSummary] {
        (session.finished?.steps ?? []).filter { $0.kind == .work }
    }

    private func distance(_ totals: RunTotals?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 2) {
            Text(session.display.distanceText(totals?.distanceM ?? session.distance))
                .watchFont(.hero, size: 44)
                .foregroundStyle(.white)
            Text(session.display.unit.symbol)
                .watchFont(.text(.medium), size: 14)
                .foregroundStyle(Tokens.Watch.label)
        }
    }

    private func time(_ totals: RunTotals?, alignment: HorizontalAlignment = .trailing) -> some View {
        VStack(alignment: alignment, spacing: 0) {
            Text(WatchFormat.clock(totals?.movingSec ?? session.elapsed))
                .watchFont(.number, size: 22)
                .foregroundStyle(.white)
            MicroLabel("Time", size: 10)
        }
    }
}

/// One line of the save state: a check mark, a clock for a state that still changes, or the failure in pink.
private struct SaveLine: View {
    enum State {
        case waiting
        case done
        case failed
    }

    let state: State
    let text: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: mark.symbol)
                .watchFont(.text(.heavy), size: 11)
                .foregroundStyle(mark.colour)
            Text(text)
                .watchFont(.text(.regular), size: 14)
                .foregroundStyle(state == .failed ? Tokens.Watch.over : .white)
        }
        .accessibilityElement(children: .combine)
    }

    private var mark: (symbol: String, colour: Color) {
        switch state {
        case .waiting: return ("clock", Tokens.Watch.label)
        case .done: return ("checkmark", Tokens.Watch.inTarget)
        case .failed: return ("xmark", Tokens.Watch.over)
        }
    }
}

/// The 2 by 2 grid of averages after the finish. The columns stack at a large text size.
private struct TotalsGrid: View {
    let totals: RunTotals?
    let display: WatchDisplay

    var body: some View {
        VStack(spacing: 4) {
            Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
            WatchColumns(count: 2) {
                MetricCell(label: "Avg pace", value: display.paceText(totals?.averagePaceSecPerKm), unit: display.unit.paceSymbol, size: 22)
                MetricCell(label: "Avg power", value: display.powerText(totals?.averagePowerW), unit: display.powerUnit, size: 22)
            }
            Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
            WatchColumns(count: 2) {
                MetricCell(label: "Avg HR", value: WatchFormat.whole(totals?.averageHeartRateBpm), unit: "bpm", size: 22)
                MetricCell(label: "Cadence", value: WatchFormat.whole(totals?.averageCadenceSpm), unit: "spm", size: 22)
            }
        }
    }
}

/// The work steps or the laps of the run in aligned columns: the average of the target value, a second average
/// and the zone of each rep.
///
/// Power and pace are the columns, or heart rate and pace for reps on heart rate. Pace is first for reps on pace.
/// At a large text size each rep becomes a block: the rep on one line, its two averages with units under it.
private struct RepLaps: View {
    let reps: [WatchStepSummary]
    /// The name of one row, `Rep` or `Lap`.
    let name: String
    let display: WatchDisplay
    @Environment(\.dynamicTypeSize) private var textSize
    @ScaledMetric(relativeTo: .caption2) private var place: CGFloat = 34

    private static let mark: CGFloat = 14

    private func spoken(index: Int, rep: WatchStepSummary) -> String {
        var parts = ["\(name) \(index + 1)"]
        for measure in columns where rep.average(of: measure) != nil {
            parts.append("\(display.text(rep.average(of: measure), of: measure)) \(spokenUnit(measure))")
        }
        switch rep.zone {
        case .under: parts.append("under target")
        case .inTarget: parts.append("in target")
        case .over: parts.append("over target")
        case .none: break
        }
        return parts.joined(separator: ", ")
    }

    private func spokenUnit(_ measure: StepMeasure) -> String {
        switch measure {
        case .power: return display.cpWatts == nil ? "watts" : "percent of critical power"
        case .heartRate: return "beats per minute"
        case .pace: return display.unit == .km ? "per kilometer" : "per mile"
        }
    }

    /// The two values of each row. Reps with different targets show the power first.
    private var columns: [StepMeasure] {
        let targets = Set(reps.compactMap(\.target.measure))
        let first = targets.count == 1 ? targets.first ?? .power : .power
        return [first, first == .pace ? .power : .pace]
    }

    /// The colour of a value: the zone when the target of the rep is about this value.
    private func colour(_ rep: WatchStepSummary, _ measure: StepMeasure) -> Color {
        rep.target.measure == measure && rep.zone != .none ? zoneColour(rep.zone) : .white
    }

    var body: some View {
        let stacked = WatchTypeScale.stacksColumns(textSizeStep: textSize.step, columnCount: 3)
        VStack(spacing: 0) {
            if !stacked {
                HStack(spacing: 6) {
                    MicroLabel(name, size: 11).frame(width: place, alignment: .leading)
                    ForEach(columns, id: \.self) { measure in
                        MicroLabel(display.unitText(of: measure), size: 11).frame(maxWidth: .infinity, alignment: .trailing)
                    }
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
            ForEach(columns, id: \.self) { measure in
                Text(display.text(rep.average(of: measure), of: measure))
                    .watchFont(.number, size: 17)
                    .foregroundStyle(colour(rep, measure))
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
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
                MicroLabel("\(name) \(index + 1)", size: 12)
                Spacer(minLength: 4)
                zoneMark(rep)
            }
            ForEach(columns, id: \.self) { measure in
                Text("\(display.text(rep.average(of: measure), of: measure)) \(display.unitText(of: measure))")
                    .watchFont(.number, size: 17)
                    .foregroundStyle(colour(rep, measure))
            }
        }
        .padding(.vertical, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func zoneMark(_ rep: WatchStepSummary) -> some View {
        Image(systemName: rep.zone == .inTarget ? "checkmark" : "minus")
            .watchFont(.text(.heavy), size: 10)
            .foregroundStyle(rep.zone == .inTarget ? Tokens.Watch.inTarget : Tokens.Watch.label.opacity(0.5))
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
                Text("\(session.display.distanceText(session.distance)) \(session.display.unit.symbol)")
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
        .coversClockRow()
    }
}
