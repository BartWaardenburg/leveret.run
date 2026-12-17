import CoreBluetooth
import Foundation
import LeveretCore
import Observation

/// Finds power pods, pairs one, and reads its battery level for the pod pairing screen.
///
/// The scanner looks for pods that advertise the Cycling Power Service (`0x1818`). A pair connects to
/// the pod, reads the Battery Level (`0x2A19`) of the Battery Service (`0x180F`) when the pod has it,
/// and disconnects again. The run connects to the paired pod with ``PodPowerSource``, so the scanner
/// writes the identifier of the pod to the key that ``PodPowerSource`` reads at its start.
///
/// The scanner uses Bluetooth only while the pairing screen is open. CoreBluetooth calls it on the
/// main queue, so the delegate conformances are isolated to the main actor.
@MainActor
@Observable
final class PodPairingScanner: NSObject {
    /// The key of the remembered pod in ``PodPowerSource``. The two keys must stay equal.
    private static let rememberedPodKey = "run.leveret.pod.identifier"
    private static let cyclingPowerService = CBUUID(string: "1818")
    private static let batteryService = CBUUID(string: "180F")
    private static let batteryLevel = CBUUID(string: "2A19")
    /// The seconds that a pair waits for the battery level before it pairs without a level.
    private static let batteryTimeout = 5.0

    /// The state of the pod on the pairing screen.
    private(set) var state: PodConnectionState
    /// The identifier of the pod that the scanner connects to, while a pair runs.
    private(set) var pairingId: String?
    /// A Bluetooth problem in a few words, or `nil` while Bluetooth works.
    private(set) var problem: String?

    private let defaults: UserDefaults
    private let onPaired: (PairedPod) -> Void
    private var central: CBCentralManager?
    private var peripherals: [String: CBPeripheral] = [:]
    private var found: [DiscoveredPod] = []
    private var target: CBPeripheral?
    private var targetName = "Pod"
    /// The level that a pair keeps when the pod gives none in time: the stored level for a refresh, `nil` for a new pod.
    private var fallbackBattery: Int?
    private var wantsScan = false
    private var timeoutTask: Task<Void, Never>?

    /// Creates a scanner. It uses no Bluetooth until ``scan()`` or ``refreshBattery(of:)``.
    init(pairedPod: PairedPod?, defaults: UserDefaults = .standard, onPaired: @escaping (PairedPod) -> Void) {
        self.defaults = defaults
        self.onPaired = onPaired
        state = pairedPod.map { .connected(name: $0.name, batteryPercent: $0.batteryPercent) } ?? .none
        super.init()
    }

    /// Starts a scan for pods. The found pods replace the state, strongest signal first.
    func scan() {
        wantsScan = true
        found = []
        peripherals = [:]
        state = .scanning
        startCentral()
    }

    /// Connects to `pod`, reads its battery level, and pairs it.
    func pair(_ pod: DiscoveredPod) {
        guard let central, let peripheral = peripherals[pod.id] else { return }
        wantsScan = false
        central.stopScan()
        fallbackBattery = nil
        connect(peripheral, name: pod.name, with: central)
    }

    /// Connects to the paired pod to read its battery level again. Without the pod in range, the stored level stays.
    func refreshBattery(of pod: PairedPod) {
        guard let identifier = UUID(uuidString: pod.identifier) else { return }
        targetName = pod.name
        pairingId = pod.identifier
        fallbackBattery = pod.batteryPercent
        let central = startCentral()
        guard central.state == .poweredOn else { return }
        if let peripheral = central.retrievePeripherals(withIdentifiers: [identifier]).first {
            connect(peripheral, name: pod.name, with: central)
        } else {
            pairingId = nil
        }
    }

    /// Ends a scan without a pair.
    func cancelScan() {
        stop()
        state = .none
    }

    /// Forgets the paired pod. The next run connects to the first pod that it finds.
    func unpair() {
        stop()
        defaults.removeObject(forKey: Self.rememberedPodKey)
        state = .none
    }

    /// Ends the scan and each connection of the scanner.
    func stop() {
        wantsScan = false
        timeoutTask?.cancel()
        timeoutTask = nil
        guard let central else { return }
        central.stopScan()
        if let target {
            central.cancelPeripheralConnection(target)
        }
        target = nil
        pairingId = nil
    }

    @discardableResult
    private func startCentral() -> CBCentralManager {
        if let central {
            if central.state == .poweredOn, wantsScan {
                central.scanForPeripherals(withServices: [Self.cyclingPowerService])
            }
            return central
        }
        let central = CBCentralManager(delegate: self, queue: nil)
        self.central = central
        return central
    }

    private func connect(_ peripheral: CBPeripheral, name: String, with central: CBCentralManager) {
        target = peripheral
        targetName = name
        pairingId = peripheral.identifier.uuidString
        peripheral.delegate = self
        central.connect(peripheral)
        timeoutTask?.cancel()
        timeoutTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.batteryTimeout))
            guard !Task.isCancelled else { return }
            guard let self else { return }
            self.finish(peripheral, batteryPercent: self.fallbackBattery)
        }
    }

    /// Pairs the pod with the level that the scanner read, and ends the connection.
    private func finish(_ peripheral: CBPeripheral, batteryPercent: Int?) {
        guard target === peripheral else { return }
        timeoutTask?.cancel()
        timeoutTask = nil
        let pod = PairedPod(identifier: peripheral.identifier.uuidString, name: targetName, batteryPercent: batteryPercent)
        defaults.set(pod.identifier, forKey: Self.rememberedPodKey)
        central?.cancelPeripheralConnection(peripheral)
        target = nil
        pairingId = nil
        state = .connected(name: pod.name, batteryPercent: pod.batteryPercent)
        onPaired(pod)
    }

    private func updateProblem(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn: problem = nil
        case .unauthorized: problem = "Bluetooth not allowed"
        default: problem = "Bluetooth off"
        }
    }

    private static func name(of peripheral: CBPeripheral, advertisement: [String: Any]) -> String {
        if let name = peripheral.name, !name.isEmpty { return name }
        if let name = advertisement[CBAdvertisementDataLocalNameKey] as? String, !name.isEmpty { return name }
        return "Pod"
    }
}

extension PodPairingScanner: @MainActor CBCentralManagerDelegate {
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        updateProblem(central)
        guard central.state == .poweredOn else { return }
        if wantsScan {
            central.scanForPeripherals(withServices: [Self.cyclingPowerService])
        } else if let pairingId, target == nil, let identifier = UUID(uuidString: pairingId) {
            if let peripheral = central.retrievePeripherals(withIdentifiers: [identifier]).first {
                connect(peripheral, name: targetName, with: central)
            } else {
                self.pairingId = nil
            }
        }
    }

    func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        guard wantsScan else { return }
        let id = peripheral.identifier.uuidString
        peripherals[id] = peripheral
        let signal = RSSI.intValue == 127 ? nil : RSSI.intValue
        let pod = DiscoveredPod(id: id, name: Self.name(of: peripheral, advertisement: advertisementData), signal: signal)
        found.removeAll { $0.id == id }
        found.append(pod)
        state = .found(DiscoveredPod.sorted(found))
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        peripheral.discoverServices([Self.batteryService])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: (any Error)?) {
        guard target === peripheral else { return }
        timeoutTask?.cancel()
        timeoutTask = nil
        target = nil
        pairingId = nil
        problem = "Pod did not connect"
    }
}

extension PodPairingScanner: @MainActor CBPeripheralDelegate {
    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: (any Error)?) {
        guard error == nil, let service = peripheral.services?.first(where: { $0.uuid == Self.batteryService }) else {
            finish(peripheral, batteryPercent: nil)
            return
        }
        peripheral.discoverCharacteristics([Self.batteryLevel], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: (any Error)?) {
        guard error == nil, let level = service.characteristics?.first(where: { $0.uuid == Self.batteryLevel }) else {
            finish(peripheral, batteryPercent: nil)
            return
        }
        peripheral.readValue(for: level)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: (any Error)?) {
        guard characteristic.uuid == Self.batteryLevel else { return }
        let level = error == nil ? characteristic.value?.first.map(Int.init) : nil
        finish(peripheral, batteryPercent: level)
    }
}
