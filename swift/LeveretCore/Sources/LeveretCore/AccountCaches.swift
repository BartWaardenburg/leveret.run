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
    /// A file directly in the root has no owner, so it goes too.
    public func removeOthers(keeping scope: String) throws(PhoneCacheError) {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []
        var refusal: PhoneCacheError?
        for name in names where name != scope {
            do { try PhoneCache.removeItem(at: root.appendingPathComponent(name)) } catch { refusal = error }
        }
        if let refusal { throw refusal }
    }

    /// Gives the cache of a session to its account, after the server named the account.
    public func move(from old: String, to new: String) throws(PhoneCacheError) {
        let source = cache(scope: old).directory
        guard old != new, FileManager.default.fileExists(atPath: source.path) else { return }
        let target = cache(scope: new).directory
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
    public var ownerScope: String {
        let (kind, value) = userId.map { ("account", $0) } ?? ("session", token)
        return "\(kind)-\(SHA256.hex(Data(value.utf8)).prefix(32))"
    }
}
