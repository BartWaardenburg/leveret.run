import Foundation
import LeveretCore
import Testing
@testable import Leveret

@MainActor
@Suite struct OfflinePackTests {
    /// An earlier build stored the packs of all accounts in one folder, with the session in an owner file.
    private func storeEarlierPack(_ phone: TestPhone, _ session: StoredSession) throws {
        let pack = OfflinePackManifest(
            regionId: OfflinePackPlan.regionId(routeId: "alpha-route"), routeId: "alpha-route", name: "Alpha route", routeChangeSeq: 1,
            tilesetId: "tiles-1", bounds: GeoBounds(south: 52, west: 4, north: 53, east: 5), zoomLevels: 8...15, tileCount: 1,
            emptyTileCount: 0, byteCount: 0, labels: false, downloadedAt: Sample.now
        )
        let folder = phone.tileFolder.appendingPathComponent(pack.regionId, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try pack.encoded().write(to: folder.appendingPathComponent("manifest.json"))
        try Data(session.sessionScope.utf8).write(to: phone.tileFolder.appendingPathComponent(".owner"))
    }

    @Test(arguments: ["a", nil])
    func anUpdateMovesThePackToItsAccount(userId: String?) async throws {
        let session = StoredSession(token: "code-a", userId: userId, method: .manual)
        try await withPhone(session: session) { phone, _ in
            try storeEarlierPack(phone, session)
            await phone.model.start()
            #expect(phone.model.storedPacks.map(\.name) == ["Alpha route"])
            let owner = try #require(phone.model.session?.ownerScope)
            #expect(owner.hasPrefix("account-"))
            let accounts = phone.tileFolder.appendingPathComponent("accounts")
            #expect(try FileManager.default.contentsOfDirectory(atPath: accounts.path) == [owner])

            // A renewed session is of the same account, so its pack stays.
            await phone.signIn(as: "a")
            #expect(phone.model.storedPacks.map(\.name) == ["Alpha route"])
            await phone.signIn(as: "b")
            #expect(phone.model.storedPacks.isEmpty)
            #expect(try FileManager.default.contentsOfDirectory(atPath: accounts.path).isEmpty)
        }
    }
}
