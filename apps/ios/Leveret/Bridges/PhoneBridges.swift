import Foundation

/// The links of the phone to the watch and to Apple Health.
@MainActor
final class PhoneBridges {
    /// Starts the watch link and the Health access of `model`. Called one time at launch.
    func start(model: LeveretPhoneModel) {}

    /// Called when the scene becomes active.
    func sceneBecameActive(model: LeveretPhoneModel) {}
}
