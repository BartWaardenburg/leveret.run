import SwiftUI

/// The Home Screen widgets and the Live Activity of the phone.
@MainActor
final class PhoneSystemSurfaces {
    /// Called after each change of a value that the widgets or the Live Activity show.
    func modelChanged(_ model: LeveretPhoneModel) {}

    /// Called when the scene becomes active or goes to the background.
    func scenePhaseChanged(_ phase: ScenePhase, model: LeveretPhoneModel) {}
}
