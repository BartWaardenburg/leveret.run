import LeveretCore
import SwiftUI

/// The run settings on the watch: power smoothing, pod calibration, the distance source, auto-pause,
/// Water Lock and the race goal. A tap on a row changes the value. The Digital Crown sets the calibration and the race goal.
struct SettingsView: View {
    let store: WatchSettingsStore

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    MicroLabel("Power smoothing", size: 12)
                    HStack(spacing: 6) {
                        ForEach(PowerSmoothingWindow.allCases, id: \.self) { window in
                            let selected = store.settings.powerSmoothing == window
                            Button("\(window.seconds) s") { store.settings.powerSmoothing = window }
                                .buttonStyle(WatchButtonStyle(selected ? .primary : .secondary))
                                .accessibilityAddTraits(selected ? .isSelected : [])
                        }
                    }
                }
                .listRowBackground(Color.clear)
            }
            Section {
                NavigationLink {
                    CalibrationView(store: store)
                } label: {
                    SettingRow(label: "Stryd pod", value: String(format: "Cal %.3f", store.settings.podCalibration))
                }
                Button {
                    store.settings.distanceSource = store.settings.distanceSource == .pod ? .watch : .pod
                } label: {
                    SettingRow(label: "Source lock", value: store.settings.distanceSource == .pod ? "Pod distance" : "Watch distance")
                }
                Button {
                    store.settings.autoPause = next(store.settings.autoPause)
                } label: {
                    SettingRow(label: "Auto-pause", value: autoPauseText)
                }
                Button {
                    store.settings.waterLockAtStart.toggle()
                } label: {
                    SettingRow(label: "Water lock", value: store.settings.waterLockAtStart ? "On at start" : "Off")
                }
            }
            Section {
                NavigationLink {
                    RaceGoalView(store: store)
                } label: {
                    SettingRow(label: "Half marathon goal", value: raceText)
                }
                NavigationLink {
                    SpikeView()
                } label: {
                    SettingRow(label: "Diagnostics", value: "Pod test")
                }
            }
        }
        .navigationTitle("Settings")
        .tint(Tokens.Watch.inTarget)
    }

    private var autoPauseText: String {
        switch store.settings.autoPause {
        case .off: return "Off"
        case .easyRuns: return "Easy runs"
        case .always: return "Always"
        }
    }

    private var raceText: String {
        let goal = WatchFormat.clock(store.race.goalSec)
        guard let cap = store.race.powerCapW else { return goal }
        return "\(goal) · ≤\(Int(cap.rounded())) W"
    }

    private func next(_ mode: AutoPauseMode) -> AutoPauseMode {
        let all = AutoPauseMode.allCases
        guard let index = all.firstIndex(of: mode) else { return .off }
        return all[(index + 1) % all.count]
    }
}

/// A setting: an uppercase micro label over the value.
private struct SettingRow: View {
    let label: String
    let value: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            MicroLabel(label, size: 12)
            Text(value)
                .font(.system(size: 18, weight: .semibold).monospacedDigit())
                .foregroundStyle(.white)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity, minHeight: Tokens.Watch.touchTarget, alignment: .leading)
    }
}

/// Sets the pod calibration factor with the Digital Crown or the buttons, in steps of 0.001.
private struct CalibrationView: View {
    let store: WatchSettingsStore
    @State private var value = PodCalibration.neutral

    var body: some View {
        VStack(spacing: 8) {
            MicroLabel("Stryd pod calibration", size: 12)
            Text(String(format: "%.3f", value))
                .font(Tokens.Font.watchHero(size: 44))
                .foregroundStyle(.white)
                .focusable()
                .digitalCrownRotation(
                    $value,
                    from: PodCalibration.minimum,
                    through: PodCalibration.maximum,
                    by: 0.001,
                    sensitivity: .low,
                    isContinuous: false,
                    isHapticFeedbackEnabled: true
                )
            HStack(spacing: 8) {
                Button("-") { value = PodCalibration.clamp(value - 0.001) }
                    .buttonStyle(WatchButtonStyle(.secondary))
                Button("+") { value = PodCalibration.clamp(value + 0.001) }
                    .buttonStyle(WatchButtonStyle(.secondary))
            }
            Button("Reset to 1.000") { value = PodCalibration.neutral }
                .buttonStyle(WatchButtonStyle(.outline))
        }
        .onAppear { value = store.settings.podCalibration }
        .onChange(of: value) { _, newValue in
            store.settings.podCalibration = PodCalibration.clamp(newValue)
        }
    }
}

/// Sets the half marathon goal time with the Digital Crown in steps of 1 minute, and the power cap in steps of 5 W.
private struct RaceGoalView: View {
    let store: WatchSettingsStore
    @State private var goalMinutes = 105.0
    @State private var capWatts = 0.0

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                MicroLabel("Goal time", size: 12)
                Text(WatchFormat.clock(goalMinutes * 60))
                    .font(Tokens.Font.watchHero(size: 38))
                    .foregroundStyle(.white)
                    .focusable()
                    .digitalCrownRotation(
                        $goalMinutes,
                        from: RaceSettings.goalRange.lowerBound / 60,
                        through: RaceSettings.goalRange.upperBound / 60,
                        by: 1,
                        sensitivity: .medium,
                        isContinuous: false,
                        isHapticFeedbackEnabled: true
                    )
                HStack(spacing: 8) {
                    Button("-1 min") { goalMinutes = max(goalMinutes - 1, RaceSettings.goalRange.lowerBound / 60) }
                        .buttonStyle(WatchButtonStyle(.secondary))
                    Button("+1 min") { goalMinutes = min(goalMinutes + 1, RaceSettings.goalRange.upperBound / 60) }
                        .buttonStyle(WatchButtonStyle(.secondary))
                }
                MicroLabel("Power cap", size: 12)
                    .padding(.top, 6)
                Text(capWatts > 0 ? "≤\(Int(capWatts)) W" : "Off")
                    .font(Tokens.Font.watchHero(size: 30))
                    .foregroundStyle(.white)
                HStack(spacing: 8) {
                    Button("-5 W") { capWatts = stepCap(by: -5) }
                        .buttonStyle(WatchButtonStyle(.secondary))
                    Button("+5 W") { capWatts = stepCap(by: 5) }
                        .buttonStyle(WatchButtonStyle(.secondary))
                }
                Button("No cap") { capWatts = 0 }
                    .buttonStyle(WatchButtonStyle(.outline))
            }
            .padding(.horizontal, 4)
        }
        .onAppear {
            goalMinutes = (store.race.goalSec / 60).rounded()
            capWatts = store.race.powerCapW ?? 0
        }
        .onChange(of: goalMinutes) { _, minutes in
            store.race.goalSec = min(max(minutes.rounded() * 60, RaceSettings.goalRange.lowerBound), RaceSettings.goalRange.upperBound)
        }
        .onChange(of: capWatts) { _, watts in
            store.race.powerCapW = watts > 0 ? watts : nil
        }
    }

    /// The cap after a step of `delta` watts. A step down from the lowest cap turns the cap off.
    /// A step up from off starts at 250 W.
    private func stepCap(by delta: Double) -> Double {
        guard capWatts > 0 else { return delta > 0 ? 250 : 0 }
        let next = capWatts + delta
        if next < RaceSettings.powerCapRange.lowerBound { return 0 }
        return min(next, RaceSettings.powerCapRange.upperBound)
    }
}
