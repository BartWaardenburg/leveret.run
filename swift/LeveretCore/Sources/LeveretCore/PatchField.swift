import Foundation

/// One field of a `PATCH` request body.
///
/// The API keeps a field that the body leaves out, and clears a field that the body sets to JSON `null`.
/// A Swift optional cannot tell these two cases apart, so a patch uses this type for each nullable field.
public enum PatchField<Value: Equatable & Sendable>: Equatable, Sendable {
    /// The body leaves out the key, so the server keeps the stored value.
    case unchanged
    /// The body sends `null`, so the server clears the stored value.
    case clear
    /// The body sends the new value.
    case set(Value)

    /// Returns the field that changes `old` into `new`: `unchanged` when the two are equal.
    public static func change(from old: Value?, to new: Value?) -> PatchField {
        if old == new { return .unchanged }
        guard let new else { return .clear }
        return .set(new)
    }

    /// Returns `current` after the server applies this field.
    public func applied(to current: Value?) -> Value? {
        switch self {
        case .unchanged: current
        case .clear: nil
        case let .set(value): value
        }
    }

    /// `true` when the body sends no key for this field.
    public var isUnchanged: Bool { self == .unchanged }
}

extension KeyedEncodingContainer {
    /// Writes `field` under `key`: no key for `unchanged`, JSON `null` for `clear`, and the value for `set`.
    public mutating func encode<Value: Encodable & Equatable & Sendable>(patch field: PatchField<Value>, forKey key: Key) throws {
        switch field {
        case .unchanged: return
        case .clear: try encodeNil(forKey: key)
        case let .set(value): try encode(value, forKey: key)
        }
    }
}

extension PatchField: Hashable where Value: Hashable {}
