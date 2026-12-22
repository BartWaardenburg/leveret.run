import LeveretAPI
import LeveretCore
import SwiftUI

/// The root of the watch application: the pairing screen, the recovery of an interrupted run,
/// the home launcher, or the active run.
struct RootView: View {
    @State private var model = WatchModel()
    @State private var settings = WatchSettingsStore()
    @State private var run: RunSession?
    @State private var phoneLink = WatchPhoneLink()

    var body: some View {
        Group {
            if let run {
                ActiveRunView(session: run) { self.run = nil }
            } else {
                switch model.pairing {
                case .paired:
                    if let offered = model.offeredRun {
                        InterruptedRunView(
                            run: offered,
                            queuedCount: model.uploads.count,
                            saveFailed: model.interruptedSaveFailed,
                            resume: resumeInterrupted,
                            save: saveInterrupted
                        )
                    } else {
                        HomeView(model: model, settings: settings) { plan in
                            run = makeSession(plan)
                        }
                    }
                default:
                    PairingView(model: model)
                }
            }
        }
        .background(Tokens.Watch.ground)
        .onAppear {
            RunCommandRouter.shared.connect { handle($0) }
            phoneLink.start(model: model, settings: settings)
        }
        .onChange(of: model.savedWithoutChoice, initial: true) { _, count in
            guard count > 0 else { return }
            Task { await WorkoutRecovery.finishRecoveredSession() }
        }
    }

    private func makeSession(_ plan: RunPlan) -> RunSession {
        RunSession(plan: plan, model: model, settings: settings.settings, race: settings.race.goal)
    }

    /// Continues the interrupted run with its journal.
    ///
    /// When the journal does not open, the run is saved as is. No run then owns the recovered
    /// workout session, so the watch ends it.
    private func resumeInterrupted() {
        guard let interrupted = model.runToResume else { return }
        do {
            let session = try RunSession(
                resuming: interrupted,
                model: model,
                settings: settings.settings,
                race: settings.race.goal
            )
            model.clearInterrupted()
            run = session
            Task { await session.resumeInterrupted() }
        } catch {
            model.saveInterrupted()
            Task { await WorkoutRecovery.finishRecoveredSession() }
        }
    }

    /// Saves the interrupted run as is. The screen stays until the queue accepted the recording.
    ///
    /// After a failed save, the recovered workout session stays, so the runner can still resume.
    private func saveInterrupted() {
        guard model.saveInterrupted() else { return }
        Task { await WorkoutRecovery.finishRecoveredSession() }
    }

    /// Acts on a command of the Action button or the side buttons.
    ///
    /// Without a run, a start command starts a run of its style at once. On the pre-run screen it
    /// starts the armed run. During a run it is the primary action of the run. An interrupted run
    /// waits for the choice of the runner, so a command does nothing then.
    private func handle(_ command: RunCommand) {
        switch command {
        case let .start(style):
            if let run {
                switch run.phase {
                case .ready: Task { await run.start() }
                case .running: run.primaryAction()
                default: break
                }
                return
            }
            guard model.pairing == .paired, model.offeredRun == nil else { return }
            let session = makeSession(plan(for: style))
            run = session
            Task { await session.start() }
        case .pause:
            run?.pause()
        case .resume:
            run?.resume()
        }
    }

    private func plan(for style: LeveretWorkoutStyle) -> RunPlan {
        switch style {
        case .nextRun:
            let next = WatchPlanDay.next(dates: model.runs.map { $0.date ?? "" }, today: WatchDay.today())
            return next.map { model.runs[$0] } ?? .unstructured
        case .freeRun: return .unstructured
        case .halfMarathon: return .halfMarathon
        }
    }
}

/// The Leveret hare mark from `design/logo-final/leveret-mark-on-dark.svg`, drawn for the black ground.
/// Three filled tracks share one centre on the baseline: the inner arch and two ear tracks.
/// Each ear track leaves the bend along its tangent and ends in a round tip.
struct LeveretMark: View {
    var body: some View {
        Canvas { context, size in
            /// The centre of the tracks and the baseline, on the 64 by 64 grid of the master cut.
            let centre = (x: 23.46, y: 58.07)
            let scale = min(size.width, size.height) / 64
            func point(_ x: Double, _ y: Double) -> CGPoint { CGPoint(x: x * scale, y: y * scale) }
            /// A point at `radius` and `degrees` from the centre, with 0 degrees to the right and 90 degrees up.
            func polar(_ radius: Double, _ degrees: Double) -> CGPoint {
                let angle = degrees * .pi / 180
                return point(centre.x + radius * cos(angle), centre.y - radius * sin(angle))
            }
            func arc(_ path: inout Path, radius: Double, from start: Double, to end: Double) {
                let steps = 32
                for step in 0...steps {
                    path.addLine(to: polar(radius, start + (end - start) * Double(step) / Double(steps)))
                }
            }
            func arch(inner: Double, outer: Double) -> Path {
                var path = Path()
                path.move(to: polar(outer, 0))
                arc(&path, radius: outer, from: 0, to: 180)
                arc(&path, radius: inner, from: 180, to: 0)
                path.closeSubpath()
                return path
            }
            func earTrack(inner: Double, outer: Double, bend: Double, ear: Double) -> Path {
                let angle = bend * .pi / 180
                let width = outer - inner
                let middle = (inner + outer) / 2
                let direction = (x: -sin(angle), y: -cos(angle))
                let normal = (x: cos(angle), y: -sin(angle))
                let tip = (
                    x: centre.x + middle * cos(angle) + ear * direction.x,
                    y: centre.y - middle * sin(angle) + ear * direction.y
                )
                var path = Path()
                path.move(to: polar(outer, 0))
                arc(&path, radius: outer, from: 0, to: bend)
                let steps = 16
                for step in 0...steps {
                    let turn = Double.pi * Double(step) / Double(steps)
                    path.addLine(to: point(
                        tip.x + width / 2 * (normal.x * cos(turn) + direction.x * sin(turn)),
                        tip.y + width / 2 * (normal.y * cos(turn) + direction.y * sin(turn))
                    ))
                }
                arc(&path, radius: inner, from: bend, to: 0)
                path.closeSubpath()
                return path
            }
            context.fill(arch(inner: 8.86, outer: 19.27), with: .color(Color(hex: 0xFCF7EE)))
            context.fill(
                earTrack(inner: 22.35, outer: 28.91, bend: 66, ear: 31.31),
                with: .color(Color(hex: 0xDCE8B8))
            )
            context.fill(
                earTrack(inner: 31.99, outer: 38.54, bend: 40, ear: 34.21),
                with: .color(Color(hex: 0xB6D47A))
            )
        }
        .accessibilityHidden(true)
    }
}

/// The role of a watch button: sage for the main action, grey for the others, an outline for a
/// destructive or fallback action, and the Action Button orange for the instant start.
enum WatchButtonRole {
    case primary
    case secondary
    case outline
    case action
    /// The light button that keeps a run on the discard screen.
    case keep
}

/// A capsule button on the black ground.
///
/// A primary, action or keep button is at least 56 points high, because it is a full-width main action.
/// Another button is at least 48 points high, so two buttons side by side stay easy to hit in motion.
struct WatchButtonStyle: ButtonStyle {
    let role: WatchButtonRole
    let minHeight: CGFloat

    init(_ role: WatchButtonRole, minHeight: CGFloat? = nil) {
        self.role = role
        let standard: CGFloat
        switch role {
        case .primary, .action, .keep: standard = Tokens.Watch.primaryTarget
        case .secondary, .outline: standard = Tokens.Watch.touchTarget
        }
        self.minHeight = max(minHeight ?? standard, Tokens.Watch.touchTarget)
    }

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .watchFont(.text(.bold), size: 17)
            .foregroundStyle(foreground)
            .multilineTextAlignment(.center)
            .lineLimit(2)
            .minimumScaleFactor(0.8)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .frame(maxWidth: .infinity, minHeight: minHeight)
            .background(Capsule().fill(fill))
            .overlay(Capsule().strokeBorder(stroke, lineWidth: 1.5))
            .contentShape(Capsule())
            .opacity(configuration.isPressed ? 0.7 : 1)
    }

    private var foreground: Color {
        switch role {
        case .primary, .keep: return Tokens.Watch.ground
        case .action: return .white
        case .secondary, .outline: return Tokens.Watch.label
        }
    }

    private var fill: Color {
        switch role {
        case .primary: return Tokens.Watch.inTarget
        case .secondary: return Tokens.Watch.raised
        case .outline: return .clear
        case .action: return Tokens.Watch.action
        case .keep: return Tokens.Watch.label
        }
    }

    private var stroke: Color {
        role == .outline ? Tokens.Watch.label.opacity(0.35) : .clear
    }
}

/// A full-width button that acts only after the runner holds it for ``holdSeconds``.
///
/// A ring fills during the hold. A release before the end resets the ring. Use it for an action that
/// cannot be undone, so a tap in motion never starts it. VoiceOver offers the action directly.
struct HoldToConfirmButton: View {
    static let holdSeconds = 2.0

    let title: String
    let fill: Color
    let accessibilityHint: String
    let action: () -> Void
    @State private var progress = 0.0
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        layout {
            ZStack {
                Circle().stroke(Color.white.opacity(0.3), lineWidth: 3)
                Circle().trim(from: 0, to: progress)
                    .stroke(Color.white, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
            .frame(width: 24, height: 24)
            // The title wraps to as many lines as the text size needs, so no word of the action drops.
            Text(title)
                .watchFont(.text(.bold), size: 16)
                .foregroundStyle(.white)
                .lineLimit(nil)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, minHeight: Tokens.Watch.primaryTarget)
        .background(shape.fill(fill))
        .contentShape(shape)
        .onLongPressGesture(minimumDuration: Self.holdSeconds) {
            action()
        } onPressingChanged: { pressing in
            if pressing {
                withAnimation(.linear(duration: Self.holdSeconds)) { progress = 1 }
            } else {
                withAnimation(.easeOut(duration: 0.15)) { progress = 0 }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityHint(accessibilityHint)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { action() }
    }

    /// The ring sits before the title. At an accessibility text size the ring sits above it, so a long word of the
    /// title keeps the full width of the button.
    private var layout: AnyLayout {
        textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
            : AnyLayout(HStackLayout(spacing: 10))
    }

    /// A capsule at one line. A taller button keeps the same corner radius, so a wrapped title stays inside the fill.
    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: Tokens.Watch.primaryTarget / 2, style: .circular)
    }
}

/// A monospaced micro label in uppercase styling: the name of a screen or of a metric, such as `LAP PACE`.
///
/// VoiceOver reads the text in sentence case. A live label keeps its place, so it grows only a little with the text size.
struct MicroLabel: View {
    let text: String
    let size: CGFloat
    let colour: Color
    let role: WatchTextRole

    init(_ text: String, size: CGFloat = 12, colour: Color = Tokens.Watch.label, role: WatchTextRole = .content) {
        self.text = text
        self.size = size
        self.colour = colour
        self.role = role
    }

    var body: some View {
        Text(text.uppercased())
            .watchFont(.micro, size: size, role: role)
            .tracking(0.6)
            .foregroundStyle(colour)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .accessibilityLabel(text)
    }
}

/// The number formats of the watch screens.
enum WatchFormat {
    /// An elapsed time, rounded down to the second, such as `4:05` or `1:24:42`.
    static func clock(_ seconds: Double) -> String {
        format(max(WatchNumber.whole(seconds.rounded(.down)) ?? 0, 0))
    }

    /// A time that counts down, rounded up to the second, so the step never shows `0:00` before it ends.
    static func countdown(_ seconds: Double) -> String {
        format(max(WatchNumber.whole(seconds.rounded(.up)) ?? 0, 0))
    }

    /// A time difference with its sign, such as `-0:18` or `+1:05`.
    static func signedClock(_ seconds: Double) -> String {
        let rounded = WatchNumber.whole(seconds) ?? 0
        return (rounded < 0 ? "\u{2212}" : "+") + format(abs(rounded))
    }

    /// A pace in minutes and seconds per kilometer, or `--:--` without a pace.
    static func pace(_ secondsPerKilometer: Double?) -> String {
        guard let secondsPerKilometer, secondsPerKilometer > 0, secondsPerKilometer < 3600,
              let seconds = WatchNumber.whole(secondsPerKilometer)
        else { return "--:--" }
        return format(seconds)
    }

    /// The pace of a speed in meters per second, or `--:--` without a useful speed.
    static func pace(speed: Double?) -> String {
        guard let speed, speed > 0.5 else { return "--:--" }
        return pace(1000 / speed)
    }

    /// A distance in kilometers with `decimals` decimals.
    static func kilometers(_ meters: Double, decimals: Int = 2) -> String {
        String(format: "%.\(decimals)f", max(meters, 0) / 1000)
    }

    /// A whole number, or `--` without a value.
    static func whole(_ value: Double?) -> String {
        WatchNumber.text(value)
    }

    private static func format(_ total: Int) -> String {
        let hours = total / 3600
        let minutes = total % 3600 / 60
        let rest = total % 60
        return hours > 0
            ? String(format: "%d:%02d:%02d", hours, minutes, rest)
            : String(format: "%d:%02d", minutes, rest)
    }
}

extension Color {
    /// The colour on the always-on screen: the same hue at a lower luminance.
    func dimmed(_ isDimmed: Bool) -> Color {
        isDimmed ? opacity(0.55) : self
    }
}

/// The colour of a power zone on the black ground.
func zoneColour(_ zone: TargetZoneStatus) -> Color {
    switch zone {
    case .under: return Tokens.Watch.under
    case .inTarget: return Tokens.Watch.inTarget
    case .over: return Tokens.Watch.over
    case .none: return .white
    }
}

/// The colour of a step kind in the workout strip on the watch.
func stepKindColour(_ kind: PreparedStepKind) -> Color {
    switch kind {
    case .warmUp: return Color(hex: DesignTokens.WatchStepKind.warmUp)
    case .work: return Color(hex: DesignTokens.WatchStepKind.work)
    case .recovery: return Color(hex: DesignTokens.WatchStepKind.recovery)
    case .coolDown: return Color(hex: DesignTokens.WatchStepKind.coolDown)
    }
}

/// The pairing screens on the black ground: Pair Watch, the code until a runner claims it, and the problems.
struct PairingView: View {
    let model: WatchModel

    var body: some View {
        ScrollView {
            VStack(spacing: 8) {
                switch model.pairing {
                case .noServer:
                    LeveretMark().frame(width: 36, height: 36)
                    Text("Cannot reach Leveret")
                        .watchFont(.text(.semibold), size: 17)
                        .foregroundStyle(Tokens.Watch.over)
                        .multilineTextAlignment(.center)
                    Text("Open Leveret on iPhone to pair.")
                        .watchFont(.text(.regular), size: 13)
                        .foregroundStyle(Tokens.Watch.label)
                        .multilineTextAlignment(.center)
                case .unpaired, .paired:
                    LeveretMark().frame(width: 44, height: 44)
                    Text("Leveret")
                        .watchFont(.text(.heavy), size: 26)
                        .foregroundStyle(Tokens.Watch.label)
                    Button("Pair Watch") { model.startPairing() }
                        .buttonStyle(WatchButtonStyle(.primary))
                        .padding(.top, 4)
                    Text("Or open Leveret on iPhone.")
                        .watchFont(.text(.regular), size: 13)
                        .foregroundStyle(Tokens.Watch.label)
                        .multilineTextAlignment(.center)
                case .requesting:
                    ProgressView().tint(Tokens.Watch.inTarget)
                case let .showing(code):
                    PairingCodePanel(model: model, code: code)
                case let .failed(message):
                    Text(message)
                        .watchFont(.text(.semibold), size: 17)
                        .foregroundStyle(Tokens.Watch.over)
                        .multilineTextAlignment(.center)
                    Button("New code") { model.startPairing() }
                        .buttonStyle(WatchButtonStyle(.primary))
                }
            }
            .padding(.horizontal, 8)
            .frame(maxWidth: .infinity, minHeight: 160)
        }
        .background(Tokens.Watch.ground)
        .onDisappear { model.cancelPairing() }
    }
}

/// The pairing code with the time left, where to enter it, the wait state and Cancel.
private struct PairingCodePanel: View {
    let model: WatchModel
    let code: WatchPairingCode

    var body: some View {
        VStack(spacing: 6) {
            HStack(spacing: 6) {
                LeveretMark().frame(width: 16, height: 16)
                MicroLabel("Pair watch", size: 13)
                Spacer()
            }
            Text(WatchPairingText.grouped(code.code))
                .watchFont(.hero, size: 40)
                .foregroundStyle(.white)
                .minimumScaleFactor(0.5)
                .lineLimit(1)
                .accessibilityLabel(code.code.map(String.init).joined(separator: " "))
            TimelineView(.periodic(from: .now, by: 1)) { context in
                if let left = WatchPairingText.timeLeft(
                    expiresAtMs: code.expiresAt,
                    nowMs: Int64(context.date.timeIntervalSince1970 * 1000)
                ) {
                    Text(left)
                        .watchFont(.number, size: 15)
                        .foregroundStyle(.white)
                }
            }
            Text("Open Leveret on iPhone\nor leveret.run/watch")
                .watchFont(.text(.regular), size: 14)
                .foregroundStyle(Tokens.Watch.label)
                .multilineTextAlignment(.center)
            Text("Waiting...")
                .watchFont(.text(.medium), size: 13)
                .foregroundStyle(Tokens.Watch.label)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(Capsule().fill(Tokens.Watch.raised))
            Button("Cancel") { model.cancelPairing() }
                .buttonStyle(WatchButtonStyle(.outline))
        }
    }
}

/// The home launcher: the prepared runs by day, a free run, the half marathon race, the settings,
/// and a row to the upload queue while runs wait for upload.
///
/// The card at the top is the first run from today on. A run of an earlier day comes last. The list reads
/// the day of the watch each minute, so it is right after midnight without a connection.
struct HomeView: View {
    let model: WatchModel
    let settings: WatchSettingsStore
    let start: (RunPlan) -> Void

    var body: some View {
        NavigationStack {
            TimelineView(.everyMinute) { context in
                launcher(today: WatchDay.today(at: context.date))
            }
            .tint(Tokens.Watch.inTarget)
            .refreshable {
                await model.refreshRuns()
                await model.uploadPending()
            }
            .task {
                await model.refreshRuns()
                await model.uploadPending()
            }
        }
    }

    private func routeState(_ plan: RunPlan) -> PlanRouteRow.State {
        guard let route = plan.route else { return .none }
        return model.routes[route].map { .ready($0) } ?? .missing
    }

    private func launcher(today: String) -> some View {
        let ordered = WatchPlanDay.order(dates: model.runs.map { $0.date ?? "" }, today: today).map { model.runs[$0] }
        return List {
            Section {
                if let first = ordered.first {
                    Button { start(first) } label: {
                        PlanCard(plan: first, today: today, route: routeState(first))
                    }
                    .listRowBackground(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .fill(Tokens.Watch.raised)
                            .overlay(
                                RoundedRectangle(cornerRadius: 14, style: .continuous)
                                    .strokeBorder(Tokens.Watch.inTarget.opacity(0.8), lineWidth: 1.5)
                            )
                    )
                }
                ForEach(ordered.dropFirst()) { plan in
                    Button { start(plan) } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            PlanDayLabel(plan: plan, today: today)
                            Text(plan.name)
                                .watchFont(.text(.bold), size: 17)
                                .foregroundStyle(.white)
                                .lineLimit(2)
                            WorkoutStrip(plan: plan, activeIndex: nil, progress: nil)
                                .frame(height: 6)
                            PlanRouteRow(state: routeState(plan))
                        }
                        .padding(.vertical, 6)
                        .frame(minHeight: Tokens.Watch.touchTarget)
                    }
                }
                Button { start(.unstructured) } label: {
                    LauncherRow(title: "Open run", detail: "Pace and power", trailing: nil)
                }
                Button { start(.halfMarathon) } label: {
                    LauncherRow(
                        title: "Half marathon",
                        detail: nil,
                        trailing: WatchFormat.clock(settings.race.goalSec)
                    )
                }
                NavigationLink {
                    SettingsView(store: settings, model: model)
                } label: {
                    LauncherRow(title: "Settings", detail: nil, trailing: nil)
                }
            } header: {
                HStack(spacing: 6) {
                    LeveretMark().frame(width: 16, height: 16)
                    MicroLabel("Leveret", size: 13)
                }
            } footer: {
                if model.fetch == .offline {
                    Text("Cannot reach Leveret")
                        .watchFont(.text(.semibold), size: 13)
                        .foregroundStyle(Tokens.Watch.under)
                }
            }
            if !model.uploads.isEmpty || model.otherAccountRecordings > 0 {
                Section {
                    NavigationLink {
                        UploadQueueView(model: model)
                    } label: {
                        LauncherRow(
                            title: "Uploads",
                            detail: model.uploadSummary.isSynced ? model.uploadSummary.accountText : nil,
                            trailing: model.uploadSummary.isSynced ? nil : model.uploadSummary.settingsValue
                        )
                    }
                }
            }
        }
    }
}

/// The day of a prepared run against the day of the watch, such as `TODAY` or `SUN 27 DEC`. Today is sage.
struct PlanDayLabel: View {
    let plan: RunPlan
    let today: String

    var body: some View {
        if let date = plan.date, let label = WatchPlanDay.label(date: date, today: today) {
            MicroLabel(label, size: 12, colour: date == today ? Tokens.Watch.inTarget : Tokens.Watch.label)
        }
    }
}

/// The route of a prepared run in the list: its name with the length in a right column, or that the file is missing.
struct PlanRouteRow: View {
    enum State: Equatable {
        case none
        case missing
        case ready(WatchRouteIndex.Summary)
    }

    let state: State

    var body: some View {
        switch state {
        case .none:
            EmptyView()
        case .missing:
            MicroLabel("Route missing", size: 12, colour: Tokens.Watch.under)
        case let .ready(route):
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 0) {
                    name(route).fixedSize()
                    Spacer(minLength: 6)
                    length(route)
                }
                VStack(alignment: .leading, spacing: 0) {
                    name(route)
                    length(route)
                }
            }
            .accessibilityElement(children: .combine)
        }
    }

    private func name(_ route: WatchRouteIndex.Summary) -> some View {
        Text(route.name)
            .watchFont(.text(.medium), size: 14)
            .foregroundStyle(Tokens.Watch.label)
            .lineLimit(1)
    }

    private func length(_ route: WatchRouteIndex.Summary) -> some View {
        Text("\(WatchFormat.kilometers(route.distanceM, decimals: 1)) km")
            .watchFont(.number, size: 14)
            .foregroundStyle(Tokens.Watch.label)
            .fixedSize()
    }
}

/// The focused card of the next prepared run: its day, the name, the strip, the planned total and the route.
struct PlanCard: View {
    let plan: RunPlan
    let today: String
    let route: PlanRouteRow.State

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            PlanDayLabel(plan: plan, today: today)
            Text(plan.name)
                .watchFont(.text(.bold), size: 19)
                .foregroundStyle(.white)
                .lineLimit(2)
                .minimumScaleFactor(0.8)
            WorkoutStrip(plan: plan, activeIndex: nil, progress: nil)
                .frame(height: 7)
            if let planned = plan.plannedText {
                Text(planned)
                    .watchFont(.number, size: 14)
                    .foregroundStyle(Tokens.Watch.label)
            }
            PlanRouteRow(state: route)
        }
        .padding(.vertical, 6)
        .frame(minHeight: Tokens.Watch.touchTarget)
    }
}

/// One row of the launcher: a title, an optional detail line and an optional trailing number.
private struct LauncherRow: View {
    let title: String
    let detail: String?
    let trailing: String?

    var body: some View {
        HStack(alignment: .center) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .watchFont(.text(.semibold), size: 18)
                    .foregroundStyle(.white)
                    .lineLimit(2)
                    .minimumScaleFactor(0.7)
                if let detail {
                    Text(detail)
                        .watchFont(.text(.regular), size: 13)
                        .foregroundStyle(Tokens.Watch.label)
                }
            }
            Spacer(minLength: 4)
            if let trailing {
                Text(trailing)
                    .watchFont(.number, size: 17)
                    .foregroundStyle(Tokens.Watch.label)
                    .lineLimit(1)
                    .layoutPriority(1)
            }
        }
        .frame(minHeight: Tokens.Watch.touchTarget)
    }
}

/// The workout as blocks on a time axis. The active block is bright, the other blocks are dim.
///
/// A white tick in the active block marks the position in the step when `progress` is known.
/// On the always-on screen the strip keeps its layout and shows each block at a lower luminance.
struct WorkoutStrip: View {
    let plan: RunPlan
    let activeIndex: Int?
    let progress: Double?
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        GeometryReader { geometry in
            let seconds = plan.stripSeconds
            let total = max(seconds.reduce(0, +), 1)
            let gapCount = max(seconds.count - 1, 0)
            let gap: CGFloat = gapCount > 0 ? min(2, (geometry.size.width * 0.25) / CGFloat(gapCount)) : 0
            let width = max(geometry.size.width - gap * CGFloat(gapCount), 0)
            HStack(spacing: gap) {
                ForEach(Array(plan.steps.enumerated()), id: \.offset) { index, step in
                    let blockWidth = width * CGFloat(seconds[index] / total)
                    let tickWidth = min(2, max(1, blockWidth))
                    let active = activeIndex == index
                    let done = activeIndex.map { index < $0 } ?? false
                    Rectangle()
                        .fill(stepKindColour(step.kind).dimmed(isDimmed))
                        .opacity(activeIndex == nil || active ? 1 : (done ? 0.55 : 0.3))
                        .frame(width: blockWidth, height: step.kind == .recovery ? geometry.size.height * 0.5 : geometry.size.height)
                        .overlay(alignment: .leading) {
                            if active, let progress {
                                Rectangle()
                                    .fill(Color.white.dimmed(isDimmed))
                                    .frame(width: tickWidth, height: geometry.size.height + 4)
                                    .offset(x: max(0, min(max(0, blockWidth - tickWidth), blockWidth * CGFloat(progress))))
                            }
                        }
                }
            }
            .frame(maxHeight: .infinity, alignment: .center)
        }
        .accessibilityHidden(true)
    }
}
