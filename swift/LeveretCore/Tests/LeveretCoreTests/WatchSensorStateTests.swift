import Foundation
import LeveretCore
import Testing

@Test func autoLocksThePodOnlyWhenThePodIsConnectedAtTheStart() {
    #expect(PowerSourcePreference.auto.resolveForRun(podConnected: true) == .pod)
    #expect(PowerSourcePreference.auto.resolveForRun(podConnected: false) == .watch)
}

@Test func thePodPreferenceFallsBackToTheWatchWithoutAPod() {
    #expect(PowerSourcePreference.pod.resolveForRun(podConnected: true) == .pod)
    #expect(PowerSourcePreference.pod.resolveForRun(podConnected: false) == .watch)
    #expect(PowerSourcePreference.pod.waitsForPod)
    #expect(!PowerSourcePreference.auto.waitsForPod)
}

@Test func theWatchPreferenceNeverLocksThePod() {
    #expect(PowerSourcePreference.watch.resolveForRun(podConnected: true) == .watch)
    #expect(PowerSourcePreference.watch.resolveForRun(podConnected: false) == .watch)
    #expect(!PowerSourcePreference.watch.waitsForPod)
}

@Test func theLockLineNamesTheSourceAndTheWindow() {
    #expect(RecordingPowerSource.pod.lockLine(smoothing: .tenSeconds) == "Power: Pod, 10 s")
    #expect(RecordingPowerSource.watch.lockLine(smoothing: .threeSeconds) == "Power: Watch, 3 s")
}

@Test func theSensorsRowShowsThePodBatteryOrTheWatch() {
    let pod = PairedPod(identifier: "A", name: "Stryd", batteryPercent: 86)
    #expect(PowerSourcePreference.auto.sensorsValue(pairedPod: pod) == "Pod 86%")
    #expect(PowerSourcePreference.pod.sensorsValue(pairedPod: nil) == "No pod")
    #expect(PowerSourcePreference.watch.sensorsValue(pairedPod: pod) == "Watch")
    let noBattery = PairedPod(identifier: "A", name: "Stryd", batteryPercent: nil)
    #expect(PowerSourcePreference.auto.sensorsValue(pairedPod: noBattery) == "Pod")
}

@Test func aPairedPodDropsABatteryLevelOutOfRange() throws {
    #expect(PairedPod(identifier: "A", name: "Stryd", batteryPercent: 140).batteryPercent == nil)
    #expect(PairedPod(identifier: "A", name: "Stryd", batteryPercent: -1).batteryPercent == nil)
    let json = #"{"identifier":"A","name":"Stryd","batteryPercent":300}"#
    let decoded = try JSONDecoder().decode(PairedPod.self, from: Data(json.utf8))
    #expect(decoded.batteryPercent == nil)
    let pod = PairedPod(identifier: "A", name: "Stryd", batteryPercent: 42)
    #expect(try JSONDecoder().decode(PairedPod.self, from: JSONEncoder().encode(pod)) == pod)
}

@Test func theConnectionStateTextShowsTheBatteryOrTwoDashes() {
    #expect(PodConnectionState.none.statusText == "No pod")
    #expect(PodConnectionState.scanning.statusText == "Scanning")
    #expect(PodConnectionState.found([DiscoveredPod(id: "A", name: "Stryd", signal: -60)]).statusText == "Found 1 pod")
    #expect(PodConnectionState.connected(name: "Stryd", batteryPercent: 86).statusText == "Connected, 86%")
    #expect(PodConnectionState.connected(name: "Stryd", batteryPercent: nil).statusText == "Connected, Battery --")
}

@Test func foundPodsSortByTheStrongestSignalFirst() {
    let pods = [
        DiscoveredPod(id: "1", name: "Far", signal: -90),
        DiscoveredPod(id: "2", name: "Unknown", signal: nil),
        DiscoveredPod(id: "3", name: "Near", signal: -50),
    ]
    #expect(DiscoveredPod.sorted(pods).map(\.id) == ["3", "1", "2"])
}

@Test func storedSettingsWithoutAPowerSourceTakeAuto() throws {
    let json = #"{"powerSmoothing":3}"#
    let settings = try JSONDecoder().decode(WatchRunSettings.self, from: Data(json.utf8))
    #expect(settings.powerSource == .auto)
    #expect(settings.powerSmoothing == .threeSeconds)
    var changed = settings
    changed.powerSource = .watch
    let decoded = try JSONDecoder().decode(WatchRunSettings.self, from: JSONEncoder().encode(changed))
    #expect(decoded.powerSource == .watch)
}

@Test func aNewWatchShowsTenSecondPower() {
    #expect(WatchRunSettings.standard.powerSmoothing == .tenSeconds)
    #expect(WatchRunSettings.standard.powerSource == .auto)
}

@Test func aMissingPodThatTheRunnerExpectsIsNeverReady() {
    for pod in [SensorCheck.searching, .unavailable] {
        #expect(PowerSensorCheck(preference: .auto, hasPairedPod: true, pod: pod) == .init(source: .pod, state: pod))
        #expect(PowerSensorCheck(preference: .pod, hasPairedPod: false, pod: pod) == .init(source: .pod, state: pod))
    }
    // Board A2-02, screen 3: with Bluetooth off, the pod check shows its cross.
    let off = PowerSensorCheck(preference: .auto, hasPairedPod: false, pod: .unavailable)
    #expect(off == .init(source: .pod, state: .unavailable))
}

@Test func theWatchIsTheReadyPowerSensorWithoutAPod() {
    // Board A2-02, screen 1.
    let noPod = PowerSensorCheck(preference: .auto, hasPairedPod: false, pod: .searching)
    #expect(noPod == .init(source: .watch, state: .locked))
    let watch = PowerSensorCheck(preference: .watch, hasPairedPod: true, pod: .unavailable)
    #expect(watch == .init(source: .watch, state: .locked))
}

@Test func aConnectedPodIsReady() {
    #expect(PowerSensorCheck(preference: .auto, hasPairedPod: false, pod: .locked) == .init(source: .pod, state: .locked))
}
