import Foundation
import LeveretCore
import Testing
@testable import Leveret

@MainActor
@Suite struct OfflinePackTests {
    private let session = StoredSession(token: "code-a", userId: "a", method: .manual)

    /// Puts the pack of the route of the account `a` in `parent`.
    private func storePack(in parent: URL) throws -> URL {
        let pack = OfflinePackManifest(
            regionId: OfflinePackPlan.regionId(routeId: "alpha-route"), routeId: "alpha-route", name: "Alpha route", routeChangeSeq: 1,
            tilesetId: "tiles-1", bounds: GeoBounds(south: 52, west: 4, north: 53, east: 5), zoomLevels: 8...15, tileCount: 1,
            emptyTileCount: 0, byteCount: 0, labels: false, downloadedAt: Sample.now
        )
        let folder = parent.appendingPathComponent(pack.regionId, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try pack.encoded().write(to: folder.appendingPathComponent("manifest.json"))
        return folder
    }

    private func accountFolder(_ phone: TestPhone) -> URL {
        phone.tileFolder.appendingPathComponent("accounts/\(session.ownerScope)", isDirectory: true)
    }

    /// An earlier build stored the packs of all accounts in the root, and its owner file could name the wrong account.
    @Test(arguments: ["a", nil])
    func aPackOfAnEarlierBuildNeverShows(userId: String?) async throws {
        try await withPhone(session: StoredSession(token: "code-a", userId: userId, method: .manual)) { phone, _ in
            let folder = try storePack(in: phone.tileFolder)
            let owner = phone.tileFolder.appendingPathComponent(".owner")
            try Data(StoredSession(token: "code-a", method: .manual).ownerScope.utf8).write(to: owner)
            await phone.model.start()
            #expect(phone.model.storedPacks.isEmpty)
            #expect(!FileManager.default.fileExists(atPath: folder.path))
            #expect(!FileManager.default.fileExists(atPath: owner.path))
        }
    }

    @Test func aNewCodeForTheSameAccountKeepsItsPacks() async throws {
        try await withPhone(session: session) { phone, server in
            let folder = try storePack(in: accountFolder(phone))
            await phone.model.start()
            #expect(phone.model.storedPacks.map(\.name) == ["Alpha route"])

            server.tokens["code-a2"] = "a"
            server.hold("GET /auth/session")
            let model = phone.model
            let signIn = Task { await model.connect(server: server.baseURL.absoluteString, token: "code-a2") }
            try await server.holding("GET /auth/session")
            // The phone does not know the account yet, so the pack is on disk and does not show.
            await model.loadOfflinePacks()
            #expect(model.storedPacks.isEmpty)
            #expect(FileManager.default.fileExists(atPath: folder.path))
            server.release("GET /auth/session")
            #expect(await signIn.value)
            #expect(model.storedPacks.map(\.name) == ["Alpha route"])

            #expect(await model.connect(server: server.baseURL.absoluteString, token: "code-b"))
            #expect(model.storedPacks.isEmpty)
            #expect(!FileManager.default.fileExists(atPath: folder.path))
        }
    }

    @Test func aSignOutWithoutAKnownAccountRemovesThePacks() async throws {
        try await withPhone(session: StoredSession(token: "code-a", method: .manual)) { phone, server in
            let folder = try storePack(in: accountFolder(phone))
            server.failures["GET /auth/session"] = .status(500)
            await phone.model.start()
            #expect(phone.model.storedPacks.isEmpty)
            #expect(FileManager.default.fileExists(atPath: folder.path))
            phone.model.signOut()
            await phone.model.loadOfflinePacks()
            #expect(!FileManager.default.fileExists(atPath: folder.path))
        }
    }

    /// A pack belongs to an account, so it never needs a move to another folder.
    @Test func aDownloadWaitsUntilTheServerNamedTheAccount() async throws {
        try await withPhone(session: StoredSession(token: "code-a", method: .manual)) { phone, server in
            server.failures["GET /auth/session"] = .status(500)
            await phone.model.start()
            #expect(phone.model.mapManifest?.available == true)
            #expect(phone.model.packDownloadBlocker == "The server has not confirmed your account yet.")
            phone.model.downloadPack(routeId: "alpha-route")
            #expect(phone.model.activePacks.isEmpty)

            server.failures = [:]
            await phone.model.refresh()
            #expect(phone.model.packDownloadBlocker == nil)
        }
    }

    @Test func anUnreadableRouteKeepsItsMapAndADeletedRouteLosesIt() async throws {
        try await withPhone(session: session) { phone, server in
            let folder = try storePack(in: accountFolder(phone))
            await phone.model.start()
            #expect(phone.model.storedPacks.map(\.name) == ["Alpha route"])

            server.accounts["a"]?.unreadable = ["alpha-route"]
            await phone.model.refresh()
            #expect(phone.model.routes.map(\.id) == ["alpha-route"])
            #expect(phone.model.storedPacks.map(\.name) == ["Alpha route"])
            #expect(FileManager.default.fileExists(atPath: folder.path))
            await phone.relaunch()
            #expect(phone.model.routes.map(\.id) == ["alpha-route"] && phone.model.storedPacks.count == 1)

            server.accounts["a"]?.routes = []
            await phone.model.refresh()
            #expect(phone.model.routes.isEmpty && phone.model.storedPacks.isEmpty)
            #expect(!FileManager.default.fileExists(atPath: folder.path))
        }
    }

    /// The cache can lose a route that the phone still has a map of.
    @Test func theMapOfAnUnreadableRouteStaysWithoutTheRoute() async throws {
        try await withPhone(session: session) { phone, server in
            let folder = try storePack(in: accountFolder(phone))
            server.accounts["a"]?.unreadable = ["alpha-route"]
            await phone.model.start()
            #expect(phone.model.routes.isEmpty)
            #expect(FileManager.default.fileExists(atPath: folder.path))
        }
    }
}
