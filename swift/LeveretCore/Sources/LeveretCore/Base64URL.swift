import Foundation

/// The base64url coding of RFC 4648 section 5, as WebAuthn uses it for each byte field.
public enum Base64URL {
    /// Returns the base64url text of `data` without `=` padding.
    public static func encode(_ data: Data) -> String {
        var text = data.base64EncodedString()
        text = text.replacingOccurrences(of: "+", with: "-")
        text = text.replacingOccurrences(of: "/", with: "_")
        while text.hasSuffix("=") { text.removeLast() }
        return text
    }

    /// Returns the bytes of `text`, or `nil` when `text` is not base64.
    ///
    /// The function accepts the base64url and the standard alphabet, with or without padding.
    public static func decode(_ text: String) -> Data? {
        var standard = text.replacingOccurrences(of: "-", with: "+")
        standard = standard.replacingOccurrences(of: "_", with: "/")
        while standard.hasSuffix("=") { standard.removeLast() }
        switch standard.count % 4 {
        case 0: break
        case 2: standard += "=="
        case 3: standard += "="
        default: return nil
        }
        return Data(base64Encoded: standard)
    }
}
