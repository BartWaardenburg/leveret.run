import Foundation

/// The caches of the accounts on this iPhone: one folder for each account under one root.
///
/// A sign-out removes the root, but the file system can refuse the removal. The folder name comes from the account,
/// so a file that stays behind never opens in the session of another account.
public struct AccountCaches: Sendable {
    /// The folder that holds the folders of the accounts.
    public let root: URL

    public init(root: URL) {
        self.root = root
    }

    /// The cache of the account with `scope`, from `StoredSession.ownerScope`.
    public func cache(scope: String) -> PhoneCache {
        PhoneCache(directory: root.appendingPathComponent(scope, isDirectory: true))
    }

    /// Removes each file and folder in the root except the cache of `scope`.
    ///
    /// The files with a key in `pending` stay in the folder of their account. A file directly in the root has no owner,
    /// so it always goes.
    public func removeOthers(keeping scope: String, pending: Set<String> = []) throws(PhoneCacheError) {
        try removeFiles(skipping: scope) { _, key in pending.contains(key) }
    }

    /// Removes the caches of all accounts, except the files with a key in `pending` in the folder of `scope`.
    ///
    /// Without a `scope` the account is not known yet, and these files stay in the folder of each account.
    public func clear(keeping pending: Set<String>, of scope: String?) throws(PhoneCacheError) {
        try removeFiles { folder, key in pending.contains(key) && (scope == nil || folder == scope) }
    }

    private func removeFiles(skipping skipped: String? = nil, except keeps: (_ folder: String, _ key: String) -> Bool) throws(PhoneCacheError) {
        var refusal: PhoneCacheError?
        for folder in names(in: root) where folder != skipped {
            let url = root.appendingPathComponent(folder)
            let files = names(in: url)
            let removed = files.filter { !keeps(folder, URL(fileURLWithPath: $0).deletingPathExtension().lastPathComponent) }
            let targets = removed.count == files.count ? [url] : removed.map { url.appendingPathComponent($0) }
            for target in targets {
                do { try PhoneCache.removeItem(at: target) } catch { refusal = error }
            }
        }
        if let refusal { throw refusal }
    }

    private func names(in folder: URL) -> [String] {
        (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
    }

    /// Gives the cache of a session to its account, after the server named the account.
    ///
    /// The files of that account with a key in `pending` stay, unless the session has its own file for the key.
    public func move(from old: String, to new: String, pending: Set<String> = []) throws(PhoneCacheError) {
        let source = cache(scope: old).directory
        guard old != new, FileManager.default.fileExists(atPath: source.path) else { return }
        let target = cache(scope: new).directory
        for name in pending.map({ "\($0).json" }).sorted() {
            let kept = target.appendingPathComponent(name)
            let place = source.appendingPathComponent(name)
            guard FileManager.default.fileExists(atPath: kept.path), !FileManager.default.fileExists(atPath: place.path) else { continue }
            do {
                try FileManager.default.moveItem(at: kept, to: place)
            } catch {
                throw .writeFailed(error.localizedDescription)
            }
        }
        try PhoneCache.removeItem(at: target)
        do {
            try FileManager.default.moveItem(at: source, to: target)
        } catch {
            throw .writeFailed(error.localizedDescription)
        }
    }

    /// Removes the caches of all accounts. A missing folder is not an error.
    public func clear() throws(PhoneCacheError) {
        try PhoneCache.removeItem(at: root)
    }
}

extension StoredSession {
    /// The name of the account for the data that this iPhone keeps: a hash, and never the token or the identifier.
    ///
    /// Before the server named the account, the session is its own owner.
    public var ownerScope: String { userId.map { Self.scope("account", $0) } ?? sessionScope }

    /// The name of the owner of this session before the server named the account.
    public var sessionScope: String { Self.scope("session", token) }

    private static func scope(_ kind: String, _ value: String) -> String {
        "\(kind)-\(SHA256.hex(Data(value.utf8)).prefix(32))"
    }
}
