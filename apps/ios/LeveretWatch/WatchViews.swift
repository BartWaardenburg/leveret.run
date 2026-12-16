import LeveretCore
import SwiftUI

/// The root of the watch application: the pairing screen, the run list, or the active run.
struct RootView: View {
    @State private var model = WatchModel()
    @State private var run: RunSession?

    var body: some View {
        Group {
            if let run {
                ActiveRunView(session: run) { self.run = nil }
            } else {
                switch model.pairing {
                case .paired:
                    RunListView(model: model) { plan in
                        let session = RunSession(plan: plan, model: model)
                        run = session
                        Task { await session.start() }
                    }
                default:
                    PairingView(model: model)
                }
            }
        }
        .background(Tokens.Watch.ground)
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

/// A full-width capsule button on the black ground: sage for the main action, grey for the others.
private struct WatchButtonStyle: ButtonStyle {
    let primary: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Tokens.Font.interface(size: 16).weight(.semibold))
            .foregroundStyle(primary ? Tokens.Watch.ground : Tokens.Watch.label)
            .frame(maxWidth: .infinity, minHeight: 36)
            .background(
                Capsule().fill(primary ? Tokens.Watch.inTarget : Tokens.Watch.raised)
            )
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

/// Shows the six-character pairing code on the black ground until a runner claims it on the web.
struct PairingView: View {
    let model: WatchModel

    var body: some View {
        VStack(spacing: 8) {
            switch model.pairing {
            case .noServer:
                LeveretMark().frame(width: 36, height: 36)
                Text("No server")
                    .font(Tokens.Font.interface(size: 16).weight(.semibold))
                    .foregroundStyle(Tokens.Watch.over)
            case .unpaired, .paired:
                LeveretMark().frame(width: 44, height: 44)
                Text("Leveret")
                    .font(Tokens.Font.display(size: 26).weight(.bold))
                    .foregroundStyle(Tokens.Watch.label)
                Button("Pair") { model.startPairing() }
                    .buttonStyle(WatchButtonStyle(primary: true))
                    .padding(.top, 4)
            case .requesting:
                ProgressView().tint(Tokens.Watch.inTarget)
            case let .showing(code):
                Text("Watch code")
                    .font(Tokens.Font.interface(size: 14).weight(.semibold))
                    .foregroundStyle(Tokens.Watch.label)
                Text(code.code)
                    .font(Tokens.Font.watchHero(size: 34))
                    .tracking(3)
                    .foregroundStyle(Tokens.Watch.inTarget)
                    .minimumScaleFactor(0.5)
                    .lineLimit(1)
                    .accessibilityLabel(code.code.map(String.init).joined(separator: " "))
                Button("Cancel") { model.cancelPairing() }
                    .buttonStyle(WatchButtonStyle(primary: false))
            case let .failed(message):
                Text(message)
                    .font(Tokens.Font.interface(size: 14).weight(.semibold))
                    .foregroundStyle(Tokens.Watch.over)
                    .multilineTextAlignment(.center)
                Button("New code") { model.startPairing() }
                    .buttonStyle(WatchButtonStyle(primary: true))
            }
        }
        .padding(.horizontal, 8)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Tokens.Watch.ground)
        .onDisappear { model.cancelPairing() }
    }
}

/// The prepared runs, a run without steps, and the recordings that wait for upload.
struct RunListView: View {
    let model: WatchModel
    let start: (RunPlan) -> Void

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(model.runs) { plan in
                        Button { start(plan) } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                Text(plan.name)
                                    .font(Tokens.Font.display(size: 17).weight(.bold))
                                    .foregroundStyle(Tokens.Watch.label)
                                    .lineLimit(2)
                                WorkoutStrip(plan: plan, activeIndex: nil, progress: nil)
                                    .frame(height: 8)
                            }
                            .padding(.vertical, 4)
                        }
                        .listRowBackground(
                            RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Tokens.Watch.raised)
                        )
                    }
                    Button { start(.unstructured) } label: {
                        Text("Run without steps")
                            .font(Tokens.Font.interface(size: 16).weight(.semibold))
                            .foregroundStyle(Tokens.Watch.ground)
                            .frame(maxWidth: .infinity)
                    }
                    .listRowBackground(Capsule().fill(Tokens.Watch.inTarget))
                } header: {
                    Text("Runs")
                        .font(Tokens.Font.interface(size: 13).weight(.semibold))
                        .foregroundStyle(Tokens.Watch.label)
                } footer: {
                    if model.fetch == .offline {
                        Text("Offline")
                            .foregroundStyle(Tokens.Watch.under)
                    }
                }
                if !model.uploads.isEmpty {
                    Section {
                        ForEach(model.uploads, id: \.runId) { entry in
                            UploadRow(entry: entry, state: model.uploadStates[entry.runId] ?? .waiting) {
                                model.retry(runId: entry.runId)
                                Task { await model.uploadPending() }
                            }
                            .listRowBackground(
                                RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Tokens.Watch.raised)
                            )
                        }
                    } header: {
                        Text("Uploads")
                            .font(Tokens.Font.interface(size: 13).weight(.semibold))
                            .foregroundStyle(Tokens.Watch.label)
                    }
                }
                Section {
                    NavigationLink("Pod test") { SpikeView() }
                        .foregroundStyle(Tokens.Watch.label)
                }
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
}

/// One queued recording with its state and a retry button.
private struct UploadRow: View {
    let entry: UploadQueueEntry
    let state: WatchModel.UploadState
    let retry: () -> Void

    var body: some View {
        HStack {
            VStack(alignment: .leading) {
                Text(String(entry.runId.prefix(8)))
                    .font(Tokens.Font.interface(size: 14).weight(.semibold))
                    .foregroundStyle(Tokens.Watch.label)
                Text(label)
                    .font(Tokens.Font.interface(size: 12))
                    .foregroundStyle(isProblem ? Tokens.Watch.over : Tokens.Watch.label.opacity(0.7))
            }
            Spacer()
            if state != .uploading {
                Button("Retry", action: retry)
                    .buttonStyle(.bordered)
                    .tint(Tokens.Watch.inTarget)
            }
        }
    }

    private var label: String {
        switch state {
        case .waiting: return "Waiting"
        case .uploading: return "Uploading"
        case .failed: return "No connection"
        case let .refused(message): return message
        }
    }

    private var isProblem: Bool {
        switch state {
        case .waiting, .uploading: return false
        case .failed, .refused: return true
        }
    }
}

/// The workout as blocks on a time axis. The active block is bright, the other blocks are dim.
///
/// A white tick in the active block marks the position in the step when `progress` is known.
struct WorkoutStrip: View {
    let plan: RunPlan
    let activeIndex: Int?
    let progress: Double?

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
                    Rectangle()
                        .fill(Self.colour(step.kind))
                        .opacity(activeIndex == nil || active ? 1 : 0.4)
                        .frame(width: blockWidth, height: step.kind == .recovery ? geometry.size.height * 0.5 : geometry.size.height)
                        .overlay(alignment: .leading) {
                            if active, let progress {
                                Rectangle()
                                    .fill(Color.white)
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

    private static func colour(_ kind: PreparedStepKind) -> Color {
        switch kind {
        case .warmUp: return Color(hex: DesignTokens.WatchStepKind.warmUp)
        case .work: return Color(hex: DesignTokens.WatchStepKind.work)
        case .recovery: return Color(hex: DesignTokens.WatchStepKind.recovery)
        case .coolDown: return Color(hex: DesignTokens.WatchStepKind.coolDown)
        }
    }
}

/// The run screen: the step and the time left, the strip, one main number with its target, and the heart rate and distance.
struct ActiveRunView: View {
    let session: RunSession
    let close: () -> Void
    @State private var confirmEnd = false

    var body: some View {
        ZStack {
            Tokens.Watch.ground.ignoresSafeArea()
            switch session.phase {
            case .starting, .ending:
                ProgressView().tint(Tokens.Watch.inTarget)
            case .running:
                running
            case let .ended(queued, healthSaved):
                summary(lines: [
                    queued ? "Recording queued" : "Recording not saved",
                    healthSaved ? "Saved to Health" : "Not saved to Health",
                ], problem: !queued)
            case let .failed(message):
                summary(lines: [message], problem: true)
            }
            if case let .stepStarted(index, name) = session.stepSignal {
                ZStack {
                    stepColour(at: index).ignoresSafeArea()
                    Text(name)
                        .font(Tokens.Font.watchHero(size: 36))
                        .foregroundStyle(Tokens.Watch.ground)
                        .multilineTextAlignment(.center)
                        .minimumScaleFactor(0.5)
                        .padding(.horizontal, 8)
                }
                .transition(.opacity)
            }
        }
        .confirmationDialog("End run", isPresented: $confirmEnd) {
            Button("End", role: .destructive) { Task { await session.end() } }
        }
    }

    private var running: some View {
        VStack(spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(stepTitle)
                    .font(Tokens.Font.interface(size: 15).weight(.bold))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                Spacer(minLength: 4)
                Text(remainingText)
                    .font(Tokens.Font.watchNumber(size: 20).weight(.bold))
                    .foregroundStyle(.white)
                    .contentTransition(.identity)
            }
            if !session.plan.steps.isEmpty {
                WorkoutStrip(
                    plan: session.plan,
                    activeIndex: session.recorder.state.activeStepIndex,
                    progress: stepProgress
                )
                .frame(height: 9)
                .padding(.vertical, 2)
            }
            HStack(alignment: .firstTextBaseline, spacing: 2) {
                Text(session.power.map { String(Int($0.rounded())) } ?? "--")
                    .font(Tokens.Font.watchHero(size: 58))
                    .foregroundStyle(zoneColour)
                    .contentTransition(.identity)
                Text("W")
                    .font(Tokens.Font.interface(size: 20).weight(.bold))
                    .foregroundStyle(zoneColour)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .accessibilityElement(children: .combine)
            .accessibilityValue(zoneLabel)
            if let status = statusText {
                Text(status)
                    .font(Tokens.Font.interface(size: 14).weight(.bold))
                    .foregroundStyle(zoneColour)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            }
            HStack {
                HStack(spacing: 3) {
                    Image(systemName: "heart")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Tokens.Watch.over)
                    Text(session.heartRate.map { String(Int($0.rounded())) } ?? "--")
                        .font(Tokens.Font.watchNumber(size: 17).weight(.bold))
                        .foregroundStyle(.white)
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel("Heart rate")
                .accessibilityValue(session.heartRate.map { "\(Int($0.rounded())) bpm" } ?? "No reading")
                Spacer()
                Text(distanceText)
                    .font(Tokens.Font.watchNumber(size: 17).weight(.bold))
                    .foregroundStyle(.white)
            }
            HStack(spacing: 6) {
                Button("Lap") { session.lap() }
                    .buttonStyle(WatchButtonStyle(primary: false))
                Button("End") { confirmEnd = true }
                    .buttonStyle(WatchButtonStyle(primary: false))
            }
            .padding(.top, 2)
        }
        .padding(.horizontal, 6)
    }

    private func summary(lines: [String], problem: Bool) -> some View {
        VStack(spacing: 6) {
            Image(systemName: problem ? "exclamationmark.circle" : "checkmark")
                .font(.system(size: 22, weight: .semibold))
                .foregroundStyle(problem ? Tokens.Watch.over : .white)
            Text(distanceText)
                .font(Tokens.Font.watchHero(size: 30))
                .foregroundStyle(.white)
            Text(Self.clock(session.elapsed))
                .font(Tokens.Font.watchNumber(size: 17).weight(.semibold))
                .foregroundStyle(Tokens.Watch.label)
            ForEach(lines, id: \.self) { line in
                Text(line)
                    .font(Tokens.Font.interface(size: 13).weight(.semibold))
                    .foregroundStyle(problem ? Tokens.Watch.over : Tokens.Watch.label)
                    .multilineTextAlignment(.center)
            }
            Button("Done", action: close)
                .buttonStyle(WatchButtonStyle(primary: true))
                .padding(.top, 4)
        }
        .padding(.horizontal, 10)
    }

    /// The name of the active step. A work step adds its place among the work steps, such as `Rep 2 / 5`.
    private var stepTitle: String {
        guard let index = session.recorder.state.activeStepIndex, let step = session.activeStep else {
            return session.plan.name
        }
        guard step.kind == .work else { return step.name }
        let work = session.plan.steps.indices.filter { session.plan.steps[$0].kind == .work }
        guard work.count > 1, let place = work.firstIndex(of: index) else { return step.name }
        return step.name.contains(where: \.isNumber)
            ? step.name
            : "\(step.name) \(place + 1) of \(work.count)"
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

    private func stepColour(at index: Int) -> Color {
        guard session.plan.steps.indices.contains(index) else { return Tokens.Watch.inTarget }
        switch session.plan.steps[index].kind {
        case .warmUp: return Color(hex: DesignTokens.WatchStepKind.warmUp)
        case .work: return Color(hex: DesignTokens.WatchStepKind.work)
        case .recovery: return Color(hex: DesignTokens.WatchStepKind.recovery)
        case .coolDown: return Color(hex: DesignTokens.WatchStepKind.coolDown)
        }
    }

    private var zoneColour: Color {
        switch session.recorder.state.zoneStatus {
        case .under: return Tokens.Watch.under
        case .inTarget: return Tokens.Watch.inTarget
        case .over: return Tokens.Watch.over
        case .none: return .white
        }
    }

    private var zoneLabel: String {
        switch session.recorder.state.zoneStatus {
        case .under: return "Under target"
        case .inTarget: return "In target"
        case .over: return "Over target"
        case .none: return ""
        }
    }

    /// The zone and the target of the active step, such as `✓ In · 299-311`, or `nil` without a target.
    private var statusText: String? {
        guard let target = targetText else { return nil }
        switch session.recorder.state.zoneStatus {
        case .under: return "↓ Under · \(target)"
        case .inTarget: return "✓ In · \(target)"
        case .over: return "↑ Over · \(target)"
        case .none: return target
        }
    }

    private var targetText: String? {
        guard let step = session.activeStep else { return nil }
        switch step.target {
        case let .power(minWatts, maxWatts):
            return "\(Int(minWatts.rounded()))-\(Int(maxWatts.rounded()))"
        case let .heartRate(minBeatsPerMinute, maxBeatsPerMinute):
            return "\(Int(minBeatsPerMinute.rounded()))-\(Int(maxBeatsPerMinute.rounded())) bpm"
        case let .pace(minSecondsPerKilometer, maxSecondsPerKilometer):
            return "\(Self.clock(minSecondsPerKilometer))-\(Self.clock(maxSecondsPerKilometer)) /km"
        case .none:
            return nil
        }
    }

    private var remainingText: String {
        switch session.recorder.state.remaining {
        case let .seconds(value): return Self.clock(value)
        case let .meters(value): return "\(Int(value.rounded())) m"
        case .open: return "Open"
        case nil: return Self.clock(session.elapsed)
        }
    }

    private var distanceText: String {
        String(format: "%.2f km", max(session.distance, 0) / 1000)
    }

    private static func clock(_ seconds: Double) -> String {
        let total = max(Int(seconds.rounded(.up)), 0)
        let hours = total / 3600
        let minutes = total % 3600 / 60
        let rest = total % 60
        return hours > 0
            ? String(format: "%d:%02d:%02d", hours, minutes, rest)
            : String(format: "%d:%02d", minutes, rest)
    }
}
