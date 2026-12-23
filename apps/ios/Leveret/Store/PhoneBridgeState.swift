import Foundation
import LeveretCore
import LeveretDevice
import UIKit

/// The calls of the store to the links of the phone to the watch and to Apple Health.
///
/// `PhoneBridges` sets itself as the target at launch. The screens reach the links through the store.
@MainActor
protocol PhoneBridgeActions: AnyObject {
    /// The prepared runs or the settings of the account changed, so the watch gets a new context.
    func accountDocumentsChanged()
    /// The phone read the sessions of the account, so the end of the watch session can be another one.
    func watchSessionsRead()
    /// The session changed: a sign-in, a sign-out or the demo.
    func sessionChanged()
    /// Asks for Apple Health access, then queries the running workouts.
    func requestHealthAccess() async
    /// Queries the running workouts of Apple Health.
    func refreshHealth() async
    /// Pairs the watch of this iPhone with the account. Returns an error text, or `nil` after the handoff left.
    func pairWatchFromPhone() async -> String?
}

/// The state of the WatchConnectivity link and the credential handoff on this iPhone.
struct PhoneWatchLinkState: Equatable, Sendable {
    var link = WatchLinkState.inactive
    /// The last status of the watch in this session, or `nil`.
    var status: WatchLinkStatus?
    /// The handoff that waits for the answer of the watch, or `nil`.
    var pendingHandoff: PendingWatchHandoff?
    /// The watch sessions that the phone must still revoke on the server.
    var unrevokedIds: Set<String> = []
    /// The time when the runner ended a pairing, or `nil` after a newer pairing. Until then the phone gives no
    /// credential by itself.
    var autoPairDeclinedAtMs: Int64?
    var autoPairDeclined: Bool { autoPairDeclinedAtMs != nil }
    /// `true` while the phone runs the pairing requests.
    var isPairing = false
    /// The result of the last handoff for the pairing screen, or `nil`.
    var message: String?
}

/// The part of ``PhoneWatchLinkState`` that the phone keeps in its cache. It holds no token.
struct WatchHandoffRecord: Codable, Hashable, Sendable {
    var pendingHandoff: PendingWatchHandoff?
    var autoPairDeclined: Bool
    /// The time of the decline, or `nil` in a record of an older build.
    var autoPairDeclinedAtMs: Int64?
    var unrevokedIds: Set<String>?
}

/// The Apple Health state of this iPhone.
struct PhoneHealthState: Equatable, Sendable {
    var access = HealthAccessState.notAsked
    /// `true` when the runner allowed Leveret to write workouts.
    var canWriteWorkouts = false
    /// The last query, or `nil` before a query.
    var ledger: HealthLedger?
    var isQuerying = false
    /// The text of the last failure, or `nil`.
    var message: String?
}

/// The result of a passkey sign-in or registration.
enum PasskeySignInOutcome: Equatable, Sendable {
    case signedIn
    /// The system showed no sheet: this iPhone has no passkey for Leveret.
    case noLocalPasskey
    case cancelled
    /// The build or the server does not allow passkeys.
    case unavailable(String)
    case failed(String)
}

/// The name of this device for a new session on the server.
enum PhoneDevice {
    @MainActor static var label: String { UIDevice.current.model }
}
