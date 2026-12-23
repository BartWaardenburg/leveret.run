import Foundation
import LeveretCore
@testable import Leveret

/// The calls of the store to a watch link of a test. There is no Apple Health.
@MainActor
final class TestBridges: PhoneBridgeActions {
    private let link: PhoneWatchLink

    /// Connects `link` to `model`. The caller keeps the result, because the store does not.
    init(_ link: PhoneWatchLink, to model: LeveretPhoneModel) {
        self.link = link
        model.bridges = self
    }

    func accountDocumentsChanged() { link.accountDocumentsChanged() }
    func watchSessionsRead() { link.watchSessionsRead() }
    func sessionChanged() { link.sessionChanged() }
    func withdrawWatchHandoff() { link.withdrawHandoff() }
    func requestHealthAccess() async {}
    func refreshHealth() async {}
    func pairWatchFromPhone() async -> String? { await link.pairFromButton() }
}
