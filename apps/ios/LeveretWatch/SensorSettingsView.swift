import LeveretCore
import SwiftUI

/// The sensor settings: the pod, its calibration, the power source and window, and the distance source.
struct SensorSettingsView: View {
    let store: WatchSettingsStore

    var body: some View {
        List {
            NavigationLink {
                PodPairingView(store: store)
            } label: {
                SettingsRow(title: "Pod", value: podValue)
            }
            NavigationLink {
                CalibrationView(store: store)
            } label: {
                SettingsRow(title: "Calibration", value: store.settings.calibration.text)
            }
            NavigationLink {
                SourcePowerView(store: store)
            } label: {
                SettingsRow(
                    title: "Source",
                    value: "\(store.settings.powerSource.label) · \(store.settings.powerSmoothing.seconds) s"
                )
            }
            Button {
                store.settings.distanceSource = store.settings.distanceSource == .pod ? .watch : .pod
            } label: {
                SettingsRow(title: "Distance", value: store.settings.distanceSource == .pod ? "Pod" : "Watch")
            }
        }
        .navigationTitle("Sensors")
        .tint(Tokens.Watch.inTarget)
    }

    private var podValue: String {
        guard let pod = store.pairedPod else { return "No pod" }
        return pod.batteryPercent.map { "\($0)%" } ?? "Battery --"
    }
}

/// Pairs a pod: no pod, scanning, the found pods as large rows, and the paired pod with its battery.
///
/// A tap on a found pod pairs it. Unpair needs a hold of 2 seconds, so a tap in passing never removes the pod.
private struct PodPairingView: View {
    let store: WatchSettingsStore
    @State private var scanner: PodPairingScanner

    init(store: WatchSettingsStore) {
        self.store = store
        _scanner = State(initialValue: PodPairingScanner(pairedPod: store.pairedPod) { [store] pod in
            store.pairedPod = pod
        })
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                Text(scanner.state.statusText)
                    .font(.system(size: 20, weight: .bold).monospacedDigit())
                    .foregroundStyle(statusColour)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                if let problem = scanner.problem {
                    Text(problem)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Tokens.Watch.over)
                }
                content
            }
            .padding(.horizontal, 4)
        }
        .navigationTitle("Pod")
        .onDisappear { scanner.stop() }
    }

    @ViewBuilder private var content: some View {
        switch scanner.state {
        case .none:
            Text("Pair a pod for power, pace and distance.")
                .font(.system(size: 14))
                .foregroundStyle(Tokens.Watch.label)
            Button("Scan") { scanner.scan() }
                .buttonStyle(WatchButtonStyle(.primary))
        case .scanning:
            HStack(spacing: 8) {
                ProgressView().tint(Tokens.Watch.inTarget).frame(width: 24)
                Text("Move the pod to wake it.")
                    .font(.system(size: 14))
                    .foregroundStyle(Tokens.Watch.label)
            }
            Button("Stop") { scanner.cancelScan() }
                .buttonStyle(WatchButtonStyle(.outline))
        case let .found(pods):
            ForEach(pods) { pod in
                Button {
                    scanner.pair(pod)
                } label: {
                    FoundPodRow(pod: pod, isPairing: scanner.pairingId == pod.id)
                }
                .buttonStyle(.plain)
                .disabled(scanner.pairingId != nil)
            }
            Button("Stop") { scanner.cancelScan() }
                .buttonStyle(WatchButtonStyle(.outline))
        case let .connected(name, _):
            HStack(spacing: 8) {
                Text(name)
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if scanner.pairingId != nil {
                    ProgressView().tint(Tokens.Watch.inTarget).frame(width: 24)
                }
            }
            .frame(minHeight: Tokens.Watch.touchTarget)
            Button("Check battery") {
                if let pod = store.pairedPod { scanner.refreshBattery(of: pod) }
            }
            .buttonStyle(WatchButtonStyle(.secondary))
            .disabled(scanner.pairingId != nil)
            HoldToConfirmButton(
                title: "Hold 2 s to unpair",
                fill: Tokens.Watch.discard,
                accessibilityHint: "Hold for 2 seconds. The watch forgets the pod."
            ) {
                scanner.unpair()
                store.pairedPod = nil
            }
            .padding(.top, 12)
        }
    }

    private var statusColour: Color {
        if case .connected = scanner.state { return Tokens.Watch.inTarget }
        return Tokens.Watch.label
    }
}

/// One pod of a scan: its name and signal, as a full-width row that pairs on a tap.
private struct FoundPodRow: View {
    let pod: DiscoveredPod
    let isPairing: Bool

    var body: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(pod.name)
                    .font(.system(size: 17, weight: .bold))
                    .foregroundStyle(.white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                Text(signalText)
                    .font(.system(size: 12))
                    .foregroundStyle(Tokens.Watch.label)
            }
            Spacer(minLength: 4)
            if isPairing {
                ProgressView().tint(Tokens.Watch.inTarget).frame(width: 24)
            } else {
                Text("Pair")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(Tokens.Watch.inTarget)
            }
        }
        .padding(.horizontal, 12)
        .frame(maxWidth: .infinity, minHeight: Tokens.Watch.primaryTarget)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Tokens.Watch.raised))
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityHint("Pairs this pod")
    }

    private var signalText: String {
        guard let signal = pod.signal else { return "Signal unknown" }
        return signal >= -70 ? "Strong signal" : "Weak signal"
    }
}

/// Sets the pod calibration factor with the Digital Crown or the buttons, in steps of 0.001.
///
/// The helper rows compute a factor from a known course: a tap on Known km or Pod km points the
/// Digital Crown and the buttons at that distance. A tap on Factor takes the suggested factor.
/// The factor scales the pod pace and distance, never the power, and a run takes it at its start.
private struct CalibrationView: View {
    /// The value that the Digital Crown and the buttons change.
    private enum Field {
        case factor
        case knownKm
        case podKm

        var range: ClosedRange<Double> {
            switch self {
            case .factor: return CalibrationFactor.minimum...CalibrationFactor.maximum
            case .knownKm, .podKm: return 0.4...100
            }
        }

        var step: Double {
            switch self {
            case .factor: return CalibrationFactor.step
            case .knownKm, .podKm: return 0.01
            }
        }
    }

    let store: WatchSettingsStore
    @State private var factor = CalibrationFactor.neutral
    /// The factor when the screen opened: the factor of the run that gave the pod distance.
    @State private var baseFactor = CalibrationFactor.standard
    @State private var knownKm = 5.0
    @State private var podKm = 5.0
    @State private var field = Field.factor
    @State private var crown = CalibrationFactor.neutral

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                Text(CalibrationFactor(factor).text)
                    .font(Tokens.Font.watchHero(size: 46))
                    .foregroundStyle(field == .factor ? .white : Tokens.Watch.label)
                    .frame(maxWidth: .infinity)
                    .focusable()
                    .digitalCrownRotation(
                        $crown,
                        from: field.range.lowerBound,
                        through: field.range.upperBound,
                        by: field.step,
                        sensitivity: .low,
                        isContinuous: false,
                        isHapticFeedbackEnabled: true
                    )
                    .accessibilityLabel("Calibration factor")
                    .accessibilityValue(CalibrationFactor(factor).text)
                HStack(spacing: 8) {
                    Button { step(by: -1) } label: { Text("-").font(.system(size: 24, weight: .bold)) }
                        .buttonStyle(WatchButtonStyle(.secondary, minHeight: 52))
                        .accessibilityLabel("Lower")
                    Button { step(by: 1) } label: { Text("+").font(.system(size: 24, weight: .bold)) }
                        .buttonStyle(WatchButtonStyle(.secondary, minHeight: 52))
                        .accessibilityLabel("Raise")
                }
                HelperRow(title: "Known km", value: String(format: "%.2f", knownKm), selected: field == .knownKm) {
                    select(.knownKm)
                }
                HelperRow(title: "Pod km", value: String(format: "%.2f", podKm), selected: field == .podKm) {
                    select(.podKm)
                }
                HelperRow(title: "Factor", value: suggestedText, selected: false) {
                    if let suggested { factor = suggested }
                    select(.factor)
                }
                .disabled(suggested == nil)
                Button("Reset 1.000") {
                    factor = CalibrationFactor.neutral
                    select(.factor)
                }
                .buttonStyle(WatchButtonStyle(.outline))
                .padding(.top, 4)
                Text("Next run uses \(CalibrationFactor(factor).text)")
                    .font(.system(size: 12))
                    .foregroundStyle(Tokens.Watch.label)
                    .frame(maxWidth: .infinity)
            }
            .padding(.horizontal, 4)
        }
        .navigationTitle("Calibration")
        .onAppear {
            factor = store.settings.podCalibration
            baseFactor = store.settings.calibration
            crown = factor
        }
        .onChange(of: crown) { _, value in
            set(field, to: value)
        }
        .onChange(of: factor) { _, value in
            store.settings.podCalibration = CalibrationFactor.clamp(value)
        }
    }

    /// The factor that makes the pod give the known distance, or `nil` for a distance that gives no factor.
    private var suggested: Double? {
        baseFactor.suggestedFactor(knownKm: knownKm, podKm: podKm)
    }

    private var suggestedText: String {
        suggested.map { CalibrationFactor($0).text } ?? "--"
    }

    private func select(_ next: Field) {
        field = next
        crown = value(of: next)
    }

    private func step(by steps: Int) {
        let next = min(max(value(of: field) + Double(steps) * field.step, field.range.lowerBound), field.range.upperBound)
        set(field, to: next)
        crown = value(of: field)
    }

    private func value(of field: Field) -> Double {
        switch field {
        case .factor: return factor
        case .knownKm: return knownKm
        case .podKm: return podKm
        }
    }

    private func set(_ field: Field, to value: Double) {
        let bounded = min(max(value, field.range.lowerBound), field.range.upperBound)
        switch field {
        case .factor: factor = CalibrationFactor.clamp(bounded)
        case .knownKm: knownKm = (bounded * 100).rounded() / 100
        case .podKm: podKm = (bounded * 100).rounded() / 100
        }
    }
}

/// A helper row of the calibration: a title and a value. The selected row takes the Digital Crown.
private struct HelperRow: View {
    let title: String
    let value: String
    let selected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Text(title)
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(.white)
                Spacer(minLength: 4)
                Text(value)
                    .font(Tokens.Font.watchNumber(size: 17))
                    .foregroundStyle(selected ? Tokens.Watch.inTarget : Tokens.Watch.label)
            }
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: Tokens.Watch.touchTarget)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(selected ? Tokens.Watch.inTarget : Tokens.Watch.hairline, lineWidth: 1.5)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// The power source and the power window that the live screen shows.
private struct SourcePowerView: View {
    let store: WatchSettingsStore

    var body: some View {
        List {
            Section {
                OptionSegments(
                    options: PowerSourcePreference.allCases,
                    label: \.label,
                    selection: store.settings.powerSource
                ) { store.settings.powerSource = $0 }
                .listRowBackground(Color.clear)
            } header: {
                SettingsLabel("Sensor")
            } footer: {
                Text(sourceFooter)
                    .font(.system(size: 12))
                    .foregroundStyle(Tokens.Watch.label)
            }
            Section {
                OptionSegments(
                    options: PowerSmoothingWindow.allCases,
                    label: { "\($0.seconds) s" },
                    selection: store.settings.powerSmoothing
                ) { store.settings.powerSmoothing = $0 }
                .listRowBackground(Color.clear)
            } header: {
                SettingsLabel("Power shown")
            }
        }
        .navigationTitle("Source")
        .tint(Tokens.Watch.inTarget)
    }

    private var sourceFooter: String {
        switch store.settings.powerSource {
        case .auto: return "Pod when it is connected at the start. A run keeps one source."
        case .pod: return "The start waits for the pod. A run keeps one source."
        case .watch: return "Watch power, also with a pod."
        }
    }
}
