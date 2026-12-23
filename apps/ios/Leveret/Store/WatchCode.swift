/// The pairing code that the watch shows: 6 capital letters and digits without the ones that look alike.
enum WatchCode {
    static let length = 6
    /// The characters of the codes of the server.
    private static let alphabet = Set("23456789ABCDEFGHJKMNPQRSTUVWXYZ")

    /// The code in a typed or pasted text. It drops the spaces and each character that no code has.
    static func typed(_ text: String) -> String { String(text.uppercased().filter(alphabet.contains).prefix(length)) }

    static func isComplete(_ code: String) -> Bool { code.count == length }
}
