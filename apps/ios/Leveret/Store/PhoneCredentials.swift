import Foundation
import Security

/// The server address and the session token of the phone.
///
/// The address is in the user defaults. The token is in the Keychain, on this device only.
enum PhoneCredentials {
    private static let service = "run.leveret.phone"
    private static let account = "session"
    private static let serverKey = "leveret.serverURL"

    /// The API address, or `nil` when the runner set none or the text is not an `http` or `https` URL.
    static var serverURL: URL? {
        guard let text = UserDefaults.standard.string(forKey: serverKey) else { return nil }
        return validURL(text)
    }

    /// The stored session token, or `nil`.
    static var token: String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// Returns the URL of `text` when it is an `http` or `https` address with a host.
    static func validURL(_ text: String) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed), url.scheme == "https" || url.scheme == "http", url.host() != nil else { return nil }
        return url
    }

    /// Stores the address and the token. Returns `false` when the address is not valid or the Keychain refused the token.
    @discardableResult
    static func save(server: String, token: String) -> Bool {
        guard let url = validURL(server), !token.isEmpty, clear() else { return false }
        let attributes: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: Data(token.utf8),
        ]
        guard SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess else { return false }
        UserDefaults.standard.set(url.absoluteString, forKey: serverKey)
        return true
    }

    /// Removes the address and the token. Returns `false` when the Keychain refused to remove a stored token,
    /// so the caller can warn that the token is still on the device.
    static func clear() -> Bool {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let status = SecItemDelete(query as CFDictionary)
        UserDefaults.standard.removeObject(forKey: serverKey)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}
