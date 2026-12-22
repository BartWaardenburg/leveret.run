import Foundation
import LeveretAPI

/// The two ways of the store to the server. The auth requests use a session without cookies.
struct PhoneTransport: Sendable {
    var session: URLSession = PhoneAPI.uncached
    var authSender: any HTTPSending = CookielessSender()
}
