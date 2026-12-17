import LeveretCore
import SwiftUI
import WatchKit

/// The settings root on the watch: four full-width rows with the current value at the trailing edge.
///
/// Run holds the power window, auto-pause, Water Lock and the race goal. Sensors holds the pod, its
/// calibration, the power source and the distance source. Uploads opens the upload queue. Watch shows
/// the pairing, the battery and Low Power Mode.
struct SettingsView: View {
    let store: WatchSettingsStore
    let model: WatchModel

    var body: some View {
        List {
            NavigationLink {
                RunSettingsView(store: store)
            } label: {
                SettingsRow(title: "Run", value: "\(store.settings.powerSmoothing.seconds) s")
            }
            NavigationLink {
                SensorSettingsView(store: store)
            } label: {
                SettingsRow(title: "Sensors", value: store.settings.powerSource.sensorsValue(pairedPod: store.pairedPod))
            }
            NavigationLink {
                UploadQueueView(model: model)
            } label: {
                SettingsRow(title: "Uploads", value: model.uploadSummary.settingsValue)
            }
            NavigationLink {
                WatchStatusView(model: model)
            } label: {
                SettingsRow(title: "Watch", value: watchValue)
            }
        }
        .navigationTitle("Settings")
        .tint(Tokens.Watch.inTarget)
    }

    private var watchValue: String {
        if ProcessInfo.processInfo.isLowPowerModeEnabled { return "Low Power" }
        return model.isPaired ? "Paired" : "Not paired"
    }
}

/// A full-width settings row, 56 points high: the title, and the current value at the trailing edge.
struct SettingsRow: View {
    let title: String
    let value: String
    var valueColour: Color = Tokens.Watch.label

    var body: some View {
        HStack(spacing: 6) {
            Text(title)
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(.white)
                .lineLimit(1)
            Spacer(minLength: 4)
            Text(value)
                .font(Tokens.Font.watchNumber(size: 16))
                .foregroundStyle(valueColour)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity, minHeight: Tokens.Watch.primaryTarget, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// A sentence-case label over a group of settings.
struct SettingsLabel: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(Tokens.Watch.label)
            .lineLimit(1)
    }
}

/// A row of equal buttons, 48 points high, for a choice of two to four options. The selected option is sage.
struct OptionSegments<Value: Hashable>: View {
    let options: [Value]
    let label: (Value) -> String
    let selection: Value
    let choose: (Value) -> Void

    var body: some View {
        HStack(spacing: 4) {
            ForEach(options, id: \.self) { option in
                let selected = option == selection
                Button {
                    choose(option)
                } label: {
                    Text(label(option))
                        .font(.system(size: 15, weight: .bold).monospacedDigit())
                        .foregroundStyle(selected ? Tokens.Watch.ground : Tokens.Watch.label)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                        .frame(maxWidth: .infinity, minHeight: Tokens.Watch.touchTarget)
                        .background(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .fill(selected ? Tokens.Watch.inTarget : Tokens.Watch.raised)
                        )
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
    }
}

/// The run settings: the power window, auto-pause, Water Lock and the half marathon goal.
private struct RunSettingsView: View {
    let store: WatchSettingsStore

    var body: some View {
        List {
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
            Section {
                OptionSegments(
                    options: AutoPauseMode.allCases,
                    label: autoPauseLabel,
                    selection: store.settings.autoPause
                ) { store.settings.autoPause = $0 }
                .listRowBackground(Color.clear)
            } header: {
                SettingsLabel("Auto-pause")
            } footer: {
                Text(autoPauseFooter)
                    .font(.system(size: 12))
                    .foregroundStyle(Tokens.Watch.label)
            }
            Section {
                Button {
                    store.settings.waterLockAtStart.toggle()
                } label: {
                    SettingsRow(title: "Water lock", value: store.settings.waterLockAtStart ? "On at start" : "Off")
                }
                NavigationLink {
                    RaceGoalView(store: store)
                } label: {
                    SettingsRow(title: "Half marathon", value: raceText)
                }
            }
        }
        .navigationTitle("Run")
        .tint(Tokens.Watch.inTarget)
    }

    private func autoPauseLabel(_ mode: AutoPauseMode) -> String {
        switch mode {
        case .off: return "Off"
        case .easyRuns: return "Easy"
        case .always: return "Always"
        }
    }

    private var autoPauseFooter: String {
        switch store.settings.autoPause {
        case .off: return "The clock never stops by itself."
        case .easyRuns: return "Easy runs only. Workouts and races keep counting."
        case .always: return "Every run except a race."
        }
    }

    private var raceText: String {
        let goal = WatchFormat.clock(store.race.goalSec)
        guard let cap = store.race.powerCapW else { return goal }
        return "\(goal) · ≤\(Int(cap.rounded())) W"
    }
}

/// The state of the watch: the account pairing, the battery and Low Power Mode, and the pod test.
private struct WatchStatusView: View {
    let model: WatchModel
    @State private var battery = WatchBatteryStatus(level: -1, lowPowerMode: false)

    var body: some View {
        List {
            SettingsRow(title: "Account", value: model.isPaired ? "Paired" : "Not paired")
            SettingsRow(title: "Battery", value: battery.percent.map { "\($0)%" } ?? "--")
            SettingsRow(
                title: "Low Power",
                value: battery.lowPowerMode ? "On · AOD off" : "Off",
                valueColour: battery.lowPowerMode ? Tokens.Watch.under : Tokens.Watch.label
            )
            NavigationLink {
                SpikeView()
            } label: {
                SettingsRow(title: "Pod test", value: "Diagnostics")
            }
        }
        .navigationTitle("Watch")
        .onAppear {
            let device = WKInterfaceDevice.current()
            device.isBatteryMonitoringEnabled = true
            battery = WatchBatteryStatus(
                level: Double(device.batteryLevel),
                lowPowerMode: ProcessInfo.processInfo.isLowPowerModeEnabled
            )
        }
        .onDisappear {
            WKInterfaceDevice.current().isBatteryMonitoringEnabled = false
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
                SettingsLabel("Goal time")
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
                SettingsLabel("Power cap")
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
