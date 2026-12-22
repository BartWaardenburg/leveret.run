import Foundation

/// The tabs that a `leveret://` link opens on the phone, for example `leveret://plan` from a widget.
public enum PhoneDeepLink: String, CaseIterable, Hashable, Sendable {
    case today
    case plan
    case runs
    case fitness

    /// The URL scheme of the phone application.
    public static let scheme = "leveret"

    /// The link text of the tab, for example `leveret://fitness`.
    public var link: String { "\(Self.scheme)://\(rawValue)" }

    /// Returns the tab of `url`, or `nil` when `url` is not a `leveret://<tab>` link.
    ///
    /// The scheme and the host ignore case. A trailing slash is allowed. Another path gives `nil`.
    public static func tab(for url: URL) -> PhoneDeepLink? {
        guard url.scheme?.lowercased() == scheme,
              let host = url.host?.lowercased(),
              url.path.isEmpty || url.path == "/"
        else { return nil }
        return PhoneDeepLink(rawValue: host)
    }
}
