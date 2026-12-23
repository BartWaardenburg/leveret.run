import Foundation

/// The links of the phone to the watch and to Apple Health.
@MainActor
final class PhoneBridges: PhoneBridgeActions {
    private let watchLink = PhoneWatchLink()
    private let healthLink = PhoneHealthLink()
    private weak var model: LeveretPhoneModel?

    /// Starts the watch link and the Health access of `model`. Called one time at launch.
    func start(model: LeveretPhoneModel) {
        guard self.model == nil else { return }
        self.model = model
        model.bridges = self
        watchLink.start(model: model)
        healthLink.start(model: model)
    }

    /// Called when the scene becomes active.
    func sceneBecameActive(model: LeveretPhoneModel) {
        watchLink.sceneBecameActive()
        Task { await healthLink.sceneBecameActive() }
    }

    // MARK: PhoneBridgeActions

    func accountDocumentsChanged() {
        watchLink.accountDocumentsChanged()
    }

    func watchSessionsRead() {
        watchLink.watchSessionsRead()
    }

    func sessionChanged() {
        watchLink.sessionChanged()
        healthLink.sessionChanged()
    }

    func withdrawWatchHandoff() {
        watchLink.withdrawHandoff()
    }

    func requestHealthAccess() async {
        await healthLink.requestAccess()
    }

    func refreshHealth() async {
        await healthLink.query(force: true)
    }

    func pairWatchFromPhone() async -> String? {
        await watchLink.pairFromButton()
    }
}
