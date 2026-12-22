import Foundation
import LeveretCore
import Security

/// The server address and the session of the phone.
///
/// The address is in the user defaults. The session is one Keychain item on this device only: the JSON
/// of a `StoredSession`. An item of an older build holds the bare token and reads as a manual session.
enum PhoneCredentials {
    private static let service = "run.leveret.phone"
    private static let account = "session"
    private static let serverKey = "leveret.serverURL"

    /// The API address of the build, from the `LeveretAPIBaseURL` key, or `nil` when the build sets none.
    ///
    /// Without it, the sign-in screen shows no passkey button.
    static var defaultServerURL: URL? {
        (Bundle.main.object(forInfoDictionaryKey: "LeveretAPIBaseURL") as? String).flatMap(validURL)
    }

    /// `true` when the sign-in screen shows the manual form: in a debug build, or in a build without an address.
    static var allowsManualSignIn: Bool {
        #if DEBUG
        return true
        #else
        return defaultServerURL == nil
        #endif
    }

    /// The API address, or `nil` when the runner set none or the text is not an `http` or `https` URL.
    static var serverURL: URL? {
        guard let text = UserDefaults.standard.string(forKey: serverKey) else { return nil }
        return validURL(text)
    }

    /// The stored session, or `nil`.
    static var session: StoredSession? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
        return StoredSession.decode(data)
    }

    /// The stored session token, or `nil`.
    static var token: String? { session?.token }

    /// Returns the URL of `text` when it is an `http` or `https` address with a host.
    static func validURL(_ text: String) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed), url.scheme == "https" || url.scheme == "http", url.host() != nil else { return nil }
        return url
    }

    /// Stores the address and a manual session with `token`. Returns `false` when the address is not valid
    /// or the Keychain refused the session.
    @discardableResult
    static func save(server: String, token: String) -> Bool {
        guard !token.isEmpty else { return false }
        return save(server: server, session: StoredSession(token: token, method: .manual))
    }

    /// Stores the address and the session. Returns `false` when the address is not valid or the Keychain
    /// refused the session.
    @discardableResult
    static func save(server: String, session: StoredSession) -> Bool {
        guard let url = validURL(server), !session.token.isEmpty, clear() else { return false }
        guard add(session) else { return false }
        UserDefaults.standard.set(url.absoluteString, forKey: serverKey)
        return true
    }

    /// Replaces the stored session and keeps the address. Returns `false` when the Keychain refused it.
    @discardableResult
    static func update(_ session: StoredSession) -> Bool {
        guard !session.token.isEmpty, removeSession() else { return false }
        return add(session)
    }

    /// Removes the address and the session. Returns `false` when the Keychain refused to remove a stored
    /// session, so the caller can warn that the token is still on the device.
    static func clear() -> Bool {
        UserDefaults.standard.removeObject(forKey: serverKey)
        return removeSession()
    }

    /// Adds the session item. The item stays on this device and is readable after the first unlock.
    /// It never synchronizes to iCloud.
    private static func add(_ session: StoredSession) -> Bool {
        let attributes: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: session.encoded(),
        ]
        return SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess
    }

    private static func removeSession() -> Bool {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let status = SecItemDelete(query as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}
