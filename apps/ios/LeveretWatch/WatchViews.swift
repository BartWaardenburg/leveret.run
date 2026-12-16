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
        .background(.black)
    }
}

/// Shows the six-character pairing code on the black ground until a runner claims it on the web.
struct PairingView: View {
    let model: WatchModel

    var body: some View {
        VStack(spacing: 6) {
            switch model.pairing {
            case .noServer:
                Text("No server")
                    .font(Tokens.Font.interface(size: 16))
                    .foregroundStyle(Tokens.Colour.heather)
            case .unpaired, .paired:
                Text("Leveret")
                    .font(Tokens.Font.display(size: 22))
                    .foregroundStyle(.white)
                Button("Pair") { model.startPairing() }
                    .tint(Tokens.Colour.olive)
            case .requesting:
                ProgressView()
            case let .showing(code):
                Text("Watch code")
                    .font(Tokens.Font.interface(size: 14))
                    .foregroundStyle(Tokens.Colour.line)
                Text(code.code)
                    .font(.system(size: 34, weight: .semibold, design: .monospaced))
                    .foregroundStyle(.white)
                    .minimumScaleFactor(0.5)
                    .lineLimit(1)
                    .accessibilityLabel(code.code.map(String.init).joined(separator: " "))
                Button("Cancel") { model.cancelPairing() }
                    .tint(.gray)
            case let .failed(message):
                Text(message)
                    .font(Tokens.Font.interface(size: 14))
                    .foregroundStyle(Tokens.Colour.heather)
                    .multilineTextAlignment(.center)
                Button("New code") { model.startPairing() }
                    .tint(Tokens.Colour.olive)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.black)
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
                            VStack(alignment: .leading, spacing: 4) {
                                Text(plan.name)
                                    .font(Tokens.Font.interface(size: 16))
                                WorkoutStrip(plan: plan, activeIndex: nil)
                                    .frame(height: 8)
                            }
                        }
                    }
                    Button { start(.unstructured) } label: {
                        Text("Run without steps")
                            .font(Tokens.Font.interface(size: 16))
                    }
                } footer: {
                    if model.fetch == .offline {
                        Text("Offline")
                    }
                }
                if !model.uploads.isEmpty {
                    Section("Uploads") {
                        ForEach(model.uploads, id: \.runId) { entry in
                            UploadRow(entry: entry, state: model.uploadStates[entry.runId] ?? .waiting) {
                                model.retry(runId: entry.runId)
                                Task { await model.uploadPending() }
                            }
                        }
                    }
                }
                Section {
                    NavigationLink("Pod test") { SpikeView() }
                }
            }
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
                    .font(Tokens.Font.interface(size: 14))
                Text(label)
                    .font(Tokens.Font.interface(size: 12))
                    .foregroundStyle(isProblem ? Tokens.Colour.heather : .gray)
            }
            Spacer()
            if state != .uploading {
                Button("Retry", action: retry)
                    .buttonStyle(.bordered)
                    .tint(Tokens.Colour.olive)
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

/// The workout as blocks on a time axis. The active block is solid, the other blocks are pale.
struct WorkoutStrip: View {
    let plan: RunPlan
    let activeIndex: Int?

    var body: some View {
        GeometryReader { geometry in
            let seconds = plan.stripSeconds
            let total = max(seconds.reduce(0, +), 1)
            let gap: CGFloat = seconds.count > 1 ? 1 : 0
            let width = max(geometry.size.width - gap * CGFloat(max(seconds.count - 1, 0)), 0)
            HStack(spacing: gap) {
                ForEach(Array(plan.steps.enumerated()), id: \.offset) { index, step in
                    Rectangle()
                        .fill(Self.colour(step.kind))
                        .opacity(activeIndex == nil || activeIndex == index ? 1 : 0.35)
                        .frame(width: width * CGFloat(seconds[index] / total))
                }
            }
        }
        .accessibilityHidden(true)
    }

    private static func colour(_ kind: PreparedStepKind) -> Color {
        switch kind {
        case .warmUp, .coolDown: return Tokens.Colour.line
        case .work: return Tokens.Colour.olive
        case .recovery: return Tokens.Colour.heather
        }
    }
}

/// The run screen: the step, one main number, the time or distance left, and the lap and end buttons.
struct ActiveRunView: View {
    let session: RunSession
    let close: () -> Void
    @State private var confirmEnd = false

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            switch session.phase {
            case .starting, .ending:
                ProgressView()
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
            if case let .stepStarted(_, name) = session.stepSignal {
                ZStack {
                    Tokens.Colour.olive.ignoresSafeArea()
                    Text(name)
                        .font(Tokens.Font.watchNumber(size: 36))
                        .foregroundStyle(.white)
                        .multilineTextAlignment(.center)
                        .minimumScaleFactor(0.5)
                }
                .transition(.opacity)
            }
        }
        .confirmationDialog("End run", isPresented: $confirmEnd) {
            Button("End", role: .destructive) { Task { await session.end() } }
        }
    }

    private var running: some View {
        VStack(spacing: 2) {
            if !session.plan.steps.isEmpty {
                WorkoutStrip(plan: session.plan, activeIndex: session.recorder.state.activeStepIndex)
                    .frame(height: 6)
            }
            Text(session.activeStep?.name ?? session.plan.name)
                .font(Tokens.Font.interface(size: 15))
                .foregroundStyle(Tokens.Colour.line)
                .lineLimit(1)
            HStack(alignment: .firstTextBaseline, spacing: 2) {
                Text(session.power.map { String(Int($0.rounded())) } ?? "--")
                    .font(Tokens.Font.watchNumber(size: 60))
                    .foregroundStyle(zoneColour)
                    .contentTransition(.identity)
                Text("W")
                    .font(Tokens.Font.interface(size: 16))
                    .foregroundStyle(.gray)
            }
            .minimumScaleFactor(0.6)
            .accessibilityElement(children: .combine)
            .accessibilityValue(zoneLabel)
            if let target = targetText {
                Text(target)
                    .font(Tokens.Font.interface(size: 14))
                    .foregroundStyle(.gray)
            }
            HStack {
                Text(remainingText)
                    .font(Tokens.Font.watchNumber(size: 22))
                    .foregroundStyle(.white)
                Spacer()
                Text(session.heartRate.map { "\(Int($0.rounded())) bpm" } ?? "-- bpm")
                    .font(Tokens.Font.interface(size: 15))
                    .foregroundStyle(Tokens.Colour.heather)
            }
            HStack {
                Button("Lap") { session.lap() }
                    .tint(Tokens.Colour.olive)
                Button("End") { confirmEnd = true }
                    .tint(.gray)
            }
        }
        .padding(.horizontal, 4)
    }

    private func summary(lines: [String], problem: Bool) -> some View {
        VStack(spacing: 6) {
            Text(Self.clock(session.elapsed))
                .font(Tokens.Font.watchNumber(size: 34))
                .foregroundStyle(.white)
            ForEach(lines, id: \.self) { line in
                Text(line)
                    .font(Tokens.Font.interface(size: 14))
                    .foregroundStyle(problem ? Tokens.Colour.heather : Tokens.Colour.line)
                    .multilineTextAlignment(.center)
            }
            Button("Done", action: close)
                .tint(Tokens.Colour.olive)
        }
    }

    private var zoneColour: Color {
        switch session.recorder.state.zoneStatus {
        case .under: return Tokens.Colour.ochre
        case .inTarget: return Tokens.Colour.olive
        case .over: return Tokens.Colour.heather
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

    private var targetText: String? {
        guard let step = session.activeStep else { return nil }
        switch step.target {
        case let .power(minWatts, maxWatts):
            return "\(Int(minWatts.rounded()))-\(Int(maxWatts.rounded())) W"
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
