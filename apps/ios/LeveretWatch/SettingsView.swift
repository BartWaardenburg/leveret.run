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
        .coversClockRow()
        .navigationTitle("Settings")
        .tint(Tokens.Watch.inTarget)
    }

    private var watchValue: String {
        if ProcessInfo.processInfo.isLowPowerModeEnabled { return "Low Power" }
        return model.accountText
    }
}

extension WatchModel {
    /// The pairing for a settings row.
    var accountText: String {
        switch pairing {
        case .paired: return "Paired"
        case .sessionEnded: return "Signed out"
        default: return "Not paired"
        }
    }
}

/// A full-width settings row, at least 56 points high: the title, and the current value at the trailing edge.
///
/// A `detail` is a second value, such as the power window next to the power source, in its own text.
/// The value moves under the title when the row does not fit the width, for example at a large text size.
struct SettingsRow: View {
    let title: String
    let value: String
    var detail: String?
    var valueColour: Color = Tokens.Watch.label

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) {
                titleText
                Spacer(minLength: 4)
                valueText
                    .multilineTextAlignment(.trailing)
            }
            VStack(alignment: .leading, spacing: 2) {
                titleText
                valueText
            }
        }
        .padding(.vertical, 4)
        .frame(maxWidth: .infinity, minHeight: Tokens.Watch.primaryTarget, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var titleText: some View {
        Text(title)
            .watchFont(.text(.semibold), size: 17)
            .foregroundStyle(.white)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var valueText: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(value)
                .foregroundStyle(valueColour)
            if let detail {
                Text(detail)
                    .foregroundStyle(Tokens.Watch.label)
            }
        }
        .watchFont(.number, size: 16)
        .fixedSize(horizontal: false, vertical: true)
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
            .watchFont(.text(.semibold), size: 14)
            .foregroundStyle(Tokens.Watch.label)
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
                        .watchFont(.text(.bold), size: 15)
                        .foregroundStyle(selected ? Tokens.Watch.ground : Tokens.Watch.label)
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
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
                SettingsLabel("Power smoothing")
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
                    .watchFont(.text(.regular), size: 13)
                    .foregroundStyle(Tokens.Watch.label)
            }
            Section {
                Button {
                    store.settings.waterLockAtStart.toggle()
                } label: {
                    SettingsRow(title: "Water lock", value: store.settings.waterLockAtStart ? "On at start" : "Off")
                }
                Button {
                    store.settings.targetAlerts.toggle()
                } label: {
                    SettingsRow(title: "Target alerts", value: store.settings.targetAlerts ? "On" : "Off")
                }
                NavigationLink {
                    RaceGoalView(store: store)
                } label: {
                    SettingsRow(title: "Half marathon", value: raceText)
                }
            }
        }
        .coversClockRow()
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
        case .easyRuns: return "Easy runs only."
        case .always: return "Every run except a race."
        }
    }

    /// The goal time, and the power cap on a second line when the goal has one.
    private var raceText: String {
        let goal = store.race.choice.goalSec.map(WatchFormat.clock) ?? "No goal"
        guard let cap = store.race.powerCapW else { return goal }
        return "\(goal)\n≤\(Int(cap.rounded())) W"
    }
}

/// The state of the watch: the account pairing, the battery and Low Power Mode, the pod test and the source of the map data.
private struct WatchStatusView: View {
    let model: WatchModel
    @State private var battery = WatchBatteryStatus(level: -1, lowPowerMode: false)
    @State private var asksUnpair = false
    @State private var unpairFailed = false

    var body: some View {
        List {
            SettingsRow(title: "Account", value: model.accountText)
            SettingsRow(title: "Battery", value: battery.percent.map { "\($0)%" } ?? "--")
            SettingsRow(
                title: "Low Power",
                value: battery.lowPowerMode ? "On\nAOD off" : "Off",
                valueColour: battery.lowPowerMode ? Tokens.Watch.under : Tokens.Watch.label
            )
            NavigationLink {
                SpikeView()
            } label: {
                SettingsRow(title: "Pod test", value: "Diagnostics")
            }
            // The license of the map data asks for this text. The route page has no space for it.
            SettingsRow(title: "Map data", value: "© OpenStreetMap contributors")
            if model.isPaired {
                Button { asksUnpair = true } label: {
                    Text("Unpair")
                        .watchFont(.text(.semibold), size: 17)
                        .foregroundStyle(Tokens.Watch.over)
                        .frame(maxWidth: .infinity, minHeight: Tokens.Watch.primaryTarget, alignment: .leading)
                }
            }
        }
        .alert("Unpair this watch?", isPresented: $asksUnpair) {
            Button("Unpair", role: .destructive) { unpairFailed = !model.unpair() }
            Button("Cancel", role: .cancel) {}
        } message: {
            if let text = model.uploadSummary.unpairText { Text(text) }
        }
        .alert("Watch is still paired", isPresented: $unpairFailed) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("The watch could not save the change. Try again.")
        }
        .coversClockRow()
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
///
/// Without a goal it shows no time. The first step sets one.
struct RaceGoalView: View {
    let store: WatchSettingsStore
    @State private var goalMinutes: Double
    @State private var capWatts: Double

    init(store: WatchSettingsStore) {
        self.store = store
        _goalMinutes = State(initialValue: ((store.race.choice.goalSec ?? RaceSettings.firstGoalSec) / 60).rounded())
        _capWatts = State(initialValue: store.race.powerCapW ?? 0)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                SettingsLabel("Goal time")
                Text(store.race.choice.goalSec.map(WatchFormat.clock) ?? "No goal")
                    .watchFont(.hero, size: 38)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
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
                StepButtons(
                    lower: ("−1 min", { goalMinutes = max(goalMinutes - 1, RaceSettings.goalRange.lowerBound / 60) }),
                    raise: ("+1 min", { goalMinutes = min(goalMinutes + 1, RaceSettings.goalRange.upperBound / 60) })
                )
                SettingsLabel("Power cap")
                    .padding(.top, 6)
                Text(capWatts > 0 ? "≤\(Int(capWatts)) W" : "No cap")
                    .watchFont(.hero, size: 30)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                    .foregroundStyle(.white)
                StepButtons(
                    lower: ("\u{2212}5 W", { capWatts = stepCap(by: -5) }),
                    raise: ("+5 W", { capWatts = stepCap(by: 5) })
                )
                Button("No cap") { capWatts = 0 }
                    .buttonStyle(WatchButtonStyle(.outline))
            }
            .padding(.horizontal, 4)
        }
        .coversClockRow()
        .onChange(of: goalMinutes) { _, minutes in
            store.race.choice.choose(
                min(max(minutes.rounded() * 60, RaceSettings.goalRange.lowerBound), RaceSettings.goalRange.upperBound)
            )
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

/// Two secondary buttons that step a value down and up. They stack when they do not fit side by side.
struct StepButtons: View {
    let lower: (title: String, action: () -> Void)
    let raise: (title: String, action: () -> Void)

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { buttons }
            VStack(spacing: 8) { buttons }
        }
    }

    @ViewBuilder private var buttons: some View {
        Button(lower.title, action: lower.action)
            .buttonStyle(WatchButtonStyle(.secondary))
        Button(raise.title, action: raise.action)
            .buttonStyle(WatchButtonStyle(.secondary))
    }
}
