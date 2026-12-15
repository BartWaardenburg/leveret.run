#if canImport(CoreBluetooth)
import CoreBluetooth
import Foundation

/// The state of the connection to a power pod.
public enum PodState: Hashable, Sendable {
    /// Bluetooth is off, or the device has no Bluetooth.
    case bluetoothOff
    /// The runner did not allow Bluetooth for the application.
    case unauthorized
    /// The source looks for a pod that sends the Cycling Power Service.
    case searching
    /// The source found a pod, connects to it, and asks for power notifications.
    case connecting(name: String)
    /// The pod confirmed that it sends power notifications.
    case connected(name: String)
    /// The pod was connected and the link dropped. The source connects again when the pod is in range.
    case reconnecting(name: String)

    /// The state as one word, for logs.
    public var logName: String {
        switch self {
        case .bluetoothOff: "bluetoothOff"
        case .unauthorized: "unauthorized"
        case .searching: "searching"
        case .connecting: "connecting"
        case .connected: "connected"
        case .reconnecting: "reconnecting"
        }
    }
}

/// A running power pod, for example a Stryd pod, over the standard Bluetooth services.
///
/// The source reads power from the Cycling Power Service (`0x1818`, measurement `0x2A63`),
/// and speed and cadence from the Running Speed and Cadence Service (`0x1814`, measurement `0x2A53`).
/// It connects to the first pod that advertises the Cycling Power Service, and remembers it for the next start.
/// When the link drops, it asks CoreBluetooth to connect again. That request has no time limit.
/// The state is ``PodState/connected(name:)`` only after the pod confirms the power notifications.
/// When the discovery or the subscription of the power measurement fails, the source ends the link and connects again.
/// Speed and cadence are optional: an error on that service does not end the link.
///
/// Each stream has one consumer. CoreBluetooth calls the source on the main queue,
/// so the delegate conformances are isolated to the main actor.
@MainActor
public final class PodPowerSource: NSObject, PowerSource {
    private static let cyclingPowerService = CBUUID(string: "1818")
    private static let cyclingPowerMeasurement = CBUUID(string: "2A63")
    private static let runningSpeedCadenceService = CBUUID(string: "1814")
    private static let runningSpeedCadenceMeasurement = CBUUID(string: "2A53")
    private static let rememberedPodKey = "run.leveret.pod.identifier"

    private nonisolated let powerStream: AsyncStream<PowerSample>
    private let powerContinuation: AsyncStream<PowerSample>.Continuation
    private nonisolated let strideStream: AsyncStream<StrideSample>
    private let strideContinuation: AsyncStream<StrideSample>.Continuation
    private nonisolated let stateStream: AsyncStream<PodState>
    private let stateContinuation: AsyncStream<PodState>.Continuation

    private let defaults: UserDefaults
    private var central: CBCentralManager?
    private var pod: CBPeripheral?
    private var wantsConnection = false
    private var sendsPower = false

    /// The current state of the connection.
    public private(set) var state: PodState = .searching {
        didSet { stateContinuation.yield(state) }
    }

    /// Creates a source. It uses no Bluetooth until ``start()``.
    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        (powerStream, powerContinuation) = AsyncStream.makeStream(bufferingPolicy: .bufferingNewest(16))
        (strideStream, strideContinuation) = AsyncStream.makeStream(bufferingPolicy: .bufferingNewest(16))
        (stateStream, stateContinuation) = AsyncStream.makeStream(bufferingPolicy: .bufferingNewest(4))
        super.init()
    }

    /// The power readings of the pod.
    public nonisolated func samples() -> AsyncStream<PowerSample> {
        powerStream
    }

    /// The speed and cadence readings of the pod.
    public nonisolated func strideSamples() -> AsyncStream<StrideSample> {
        strideStream
    }

    /// The changes of ``state``.
    public nonisolated func states() -> AsyncStream<PodState> {
        stateStream
    }

    /// Starts Bluetooth, then connects to the remembered pod or looks for one.
    public func start() {
        wantsConnection = true
        if let central {
            connectOrScan(central)
        } else {
            central = CBCentralManager(delegate: self, queue: nil)
        }
    }

    /// Ends the connection and the scan. The streams stay open for a next ``start()``.
    public func stop() {
        wantsConnection = false
        guard let central else { return }
        central.stopScan()
        if let pod {
            central.cancelPeripheralConnection(pod)
        }
    }

    /// Forgets the remembered pod, so the next ``start()`` connects to the first pod it finds.
    public func forgetPod() {
        defaults.removeObject(forKey: Self.rememberedPodKey)
    }

    private func connectOrScan(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn:
            break
        case .unauthorized:
            state = .unauthorized
            return
        default:
            state = .bluetoothOff
            return
        }
        guard wantsConnection else { return }
        if let pod {
            if pod.state == .connected, sendsPower {
                state = .connected(name: Self.name(of: pod))
            } else if pod.state == .connected {
                state = .connecting(name: Self.name(of: pod))
                discoverServices(of: pod)
            } else {
                state = .connecting(name: Self.name(of: pod))
                central.connect(pod)
            }
            return
        }
        if let text = defaults.string(forKey: Self.rememberedPodKey),
           let identifier = UUID(uuidString: text),
           let remembered = central.retrievePeripherals(withIdentifiers: [identifier]).first {
            connect(remembered, with: central)
            return
        }
        state = .searching
        central.scanForPeripherals(withServices: [Self.cyclingPowerService])
    }

    private func connect(_ peripheral: CBPeripheral, with central: CBCentralManager) {
        central.stopScan()
        pod = peripheral
        peripheral.delegate = self
        defaults.set(peripheral.identifier.uuidString, forKey: Self.rememberedPodKey)
        state = .connecting(name: Self.name(of: peripheral))
        central.connect(peripheral)
    }

    private func discoverServices(of peripheral: CBPeripheral) {
        peripheral.discoverServices([Self.cyclingPowerService, Self.runningSpeedCadenceService])
    }

    /// Ends the link after a failed setup step. The disconnect callback connects again.
    private func restartLink(to peripheral: CBPeripheral) {
        sendsPower = false
        guard wantsConnection, let central else { return }
        state = .reconnecting(name: Self.name(of: peripheral))
        central.cancelPeripheralConnection(peripheral)
    }

    private func handleValue(of characteristic: CBUUID, data: Data) {
        let now = Date()
        if characteristic == Self.cyclingPowerMeasurement, let measurement = CyclingPowerMeasurement(data: data) {
            powerContinuation.yield(PowerSample(timestamp: now, watts: Double(measurement.watts)))
        } else if characteristic == Self.runningSpeedCadenceMeasurement,
                  let measurement = RunningSpeedCadenceMeasurement(data: data) {
            strideContinuation.yield(
                StrideSample(timestamp: now, metersPerSecond: measurement.metersPerSecond, cadence: measurement.cadence)
            )
        }
    }

    private static func name(of peripheral: CBPeripheral) -> String {
        peripheral.name ?? "Pod"
    }
}

extension PodPowerSource: @MainActor CBCentralManagerDelegate {
    public func centralManagerDidUpdateState(_ central: CBCentralManager) {
        connectOrScan(central)
    }

    public func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        guard pod == nil, wantsConnection else { return }
        connect(peripheral, with: central)
    }

    public func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        sendsPower = false
        state = .connecting(name: Self.name(of: peripheral))
        discoverServices(of: peripheral)
    }

    public func centralManager(
        _ central: CBCentralManager,
        didFailToConnect peripheral: CBPeripheral,
        error: (any Error)?
    ) {
        sendsPower = false
        guard wantsConnection else { return }
        state = .reconnecting(name: Self.name(of: peripheral))
        central.connect(peripheral)
    }

    public func centralManager(
        _ central: CBCentralManager,
        didDisconnectPeripheral peripheral: CBPeripheral,
        error: (any Error)?
    ) {
        sendsPower = false
        guard wantsConnection else {
            state = .searching
            return
        }
        state = .reconnecting(name: Self.name(of: peripheral))
        central.connect(peripheral)
    }
}

extension PodPowerSource: @MainActor CBPeripheralDelegate {
    public func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: (any Error)?) {
        let services = peripheral.services ?? []
        guard error == nil, services.contains(where: { $0.uuid == Self.cyclingPowerService }) else {
            restartLink(to: peripheral)
            return
        }
        for service in services {
            switch service.uuid {
            case Self.cyclingPowerService:
                peripheral.discoverCharacteristics([Self.cyclingPowerMeasurement], for: service)
            case Self.runningSpeedCadenceService:
                peripheral.discoverCharacteristics([Self.runningSpeedCadenceMeasurement], for: service)
            default:
                break
            }
        }
    }

    public func peripheral(
        _ peripheral: CBPeripheral,
        didDiscoverCharacteristicsFor service: CBService,
        error: (any Error)?
    ) {
        let measurement = service.uuid == Self.cyclingPowerService
            ? Self.cyclingPowerMeasurement
            : Self.runningSpeedCadenceMeasurement
        let characteristic = error == nil
            ? service.characteristics?.first(where: { $0.uuid == measurement })
            : nil
        guard let characteristic else {
            if service.uuid == Self.cyclingPowerService {
                restartLink(to: peripheral)
            }
            return
        }
        peripheral.setNotifyValue(true, for: characteristic)
    }

    public func peripheral(
        _ peripheral: CBPeripheral,
        didUpdateNotificationStateFor characteristic: CBCharacteristic,
        error: (any Error)?
    ) {
        guard characteristic.uuid == Self.cyclingPowerMeasurement else { return }
        guard error == nil, characteristic.isNotifying else {
            restartLink(to: peripheral)
            return
        }
        sendsPower = true
        state = .connected(name: Self.name(of: peripheral))
    }

    public func peripheral(
        _ peripheral: CBPeripheral,
        didUpdateValueFor characteristic: CBCharacteristic,
        error: (any Error)?
    ) {
        guard error == nil, let data = characteristic.value else { return }
        handleValue(of: characteristic.uuid, data: data)
    }
}
#endif
