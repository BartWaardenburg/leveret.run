import Foundation
import LeveretCore
import Security

/// The server address and the session of the phone.
///
/// The address is in the user defaults. The session is one Keychain item on this device only: the JSON
/// of a `StoredSession`. An item of an older build holds the bare token and reads as a manual session.
struct PhoneCredentials {
    /// The credentials of this iPhone.
    @MainActor static let device = PhoneCredentials()

    private static let serverKey = "leveret.serverURL"

    private let defaults: UserDefaults
    private let keychain: any SessionKeychain
    /// The API address of the build, or `nil` when the build sets none.
    ///
    /// Without it, the sign-in screen shows no passkey button.
    let defaultServerURL: URL?

    init(
        defaults: UserDefaults = .standard, keychain: any SessionKeychain = DeviceKeychain(), defaultServerURL: URL? = Self.buildServerURL
    ) {
        self.defaults = defaults
        self.keychain = keychain
        self.defaultServerURL = defaultServerURL
    }

    /// The address from the `LeveretAPIBaseURL` key of the build.
    private static var buildServerURL: URL? {
        (Bundle.main.object(forInfoDictionaryKey: "LeveretAPIBaseURL") as? String).flatMap(validURL)
    }

    /// `true` when the sign-in screen shows the manual form: in a debug build, or in a build without an address.
    var allowsManualSignIn: Bool {
        #if DEBUG
        return true
        #else
        return defaultServerURL == nil
        #endif
    }

    /// The API address, or `nil` when the runner set none or the text is not an `http` or `https` URL.
    var serverURL: URL? {
        guard let text = defaults.string(forKey: Self.serverKey) else { return nil }
        return Self.validURL(text)
    }

    /// The stored session, or `nil`.
    var session: StoredSession? { keychain.read().flatMap(StoredSession.decode) }

    /// The stored session token, or `nil`.
    var token: String? { session?.token }

    /// Returns the URL of `text` when it is an `http` or `https` address with a host.
    static func validURL(_ text: String) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed), url.scheme == "https" || url.scheme == "http", url.host() != nil else { return nil }
        return url
    }

    /// Stores the address and a manual session with `token`. Returns `false` when the address is not valid
    /// or the Keychain refused the session.
    @discardableResult
    func save(server: String, token: String) -> Bool {
        guard !token.isEmpty else { return false }
        return save(server: server, session: StoredSession(token: token, method: .manual))
    }

    /// Stores the address and the session. Returns `false` when the address is not valid or the Keychain
    /// refused the session.
    @discardableResult
    func save(server: String, session: StoredSession) -> Bool {
        guard let url = Self.validURL(server), !session.token.isEmpty, clear() else { return false }
        guard keychain.add(session.encoded()) else { return false }
        defaults.set(url.absoluteString, forKey: Self.serverKey)
        return true
    }

    /// Replaces the stored session and keeps the address. Returns `false` when the Keychain refused it.
    @discardableResult
    func update(_ session: StoredSession) -> Bool {
        guard !session.token.isEmpty, keychain.remove() else { return false }
        return keychain.add(session.encoded())
    }

    /// Removes the address and the session. Returns `false` when the Keychain refused to remove a stored
    /// session, so the caller can warn that the token is still on the device.
    func clear() -> Bool {
        defaults.removeObject(forKey: Self.serverKey)
        return keychain.remove()
    }
}

/// The place of the session item.
protocol SessionKeychain {
    func read() -> Data?
    /// Adds the item. Returns `false` when the Keychain refused it.
    func add(_ item: Data) -> Bool
    /// Removes the item. A missing item is not a failure.
    func remove() -> Bool
}

/// The Keychain of this iPhone.
struct DeviceKeychain: SessionKeychain {
    private static let service = "run.leveret.phone"
    private static let account = "session"

    private var item: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Self.service, kSecAttrAccount as String: Self.account]
    }

    func read() -> Data? {
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess else { return nil }
        return result as? Data
    }

    /// The item stays on this device and is readable after the first unlock. It never synchronizes to iCloud.
    func add(_ data: Data) -> Bool {
        var attributes = item
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        attributes[kSecValueData as String] = data
        return SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess
    }

    func remove() -> Bool {
        let status = SecItemDelete(item as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}
