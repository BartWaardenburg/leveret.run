import Foundation
import LeveretCore
import Testing
@testable import Leveret

@MainActor
@Suite struct PlanEditsMigrationTests {
    private static let account = StoredSession(token: "code-a", userId: "a", deviceId: "phone", method: .passkey)

    /// Puts the plan edits of an earlier app version in the cache of account `a`.
    private func storeEdits(_ phone: TestPhone) throws -> PhoneCache {
        let cache = AccountCaches(root: phone.cacheFolder).cache(scope: Self.account.ownerScope)
        let edits = PlanEditsMigration.StoredEdits(added: [
            .init(id: "local-easy-45-2026-12-27", date: "2026-12-27"), .init(id: "local-long-18-2026-12-28", date: "2026-12-28"),
        ])
        try cache.save(edits, key: PlanEditsMigration.editsKey)
        return cache
    }

    private func migrated(_ server: FakeServer) -> [String] {
        (server.accounts["a"]?.scheduled ?? []).filter { $0.id.hasPrefix("mig-") }.map(\.date).sorted()
    }

    @Test(arguments: [true, false])
    func anInterruptedMigrationGivesEachRunOneTime(serverStoredTheRuns: Bool) async throws {
        try await withPhone(session: Self.account) { phone, server in
            let cache = try storeEdits(phone)
            server.failures["POST /scheduled-runs/batch"] = serverStoredTheRuns ? .answerLost : .status(503)
            await phone.model.start()
            #expect(cache.load(Bool.self, key: PlanEditsMigration.markerKey) == nil)
            #expect(cache.load(PlanEditsMigration.StoredEdits.self, key: PlanEditsMigration.editsKey) != nil)

            server.failures = [:]
            await phone.relaunch()
            #expect(migrated(server) == ["2026-12-27", "2026-12-28"])
            #expect(phone.model.schedule?.runs.filter { $0.id.hasPrefix("mig-") }.count == 2)
            #expect(cache.load(Bool.self, key: PlanEditsMigration.markerKey)?.value == true)
            #expect(cache.load(PlanEditsMigration.StoredEdits.self, key: PlanEditsMigration.editsKey) == nil)

            let sent = server.count("POST /scheduled-runs/batch")
            await phone.relaunch()
            #expect(server.count("POST /scheduled-runs/batch") == sent)
        }
    }

    @Test func theEditsWaitThroughARenewalAndGoWithAnotherAccount() async throws {
        try await withPhone(session: Self.account) { phone, server in
            let cache = try storeEdits(phone)
            server.failures["GET /routes"] = .status(503)
            await phone.model.start()
            await phone.signIn(as: "a")
            #expect(cache.load(PlanEditsMigration.StoredEdits.self, key: PlanEditsMigration.editsKey) != nil)
            await phone.signIn(as: "b")
            #expect(cache.load(PlanEditsMigration.StoredEdits.self, key: PlanEditsMigration.editsKey) == nil)
            server.failures = [:]
            await phone.model.refresh()
            #expect(server.count("POST /scheduled-runs/batch") == 0)
        }
    }

    @Test func aSignOutDuringTheMigrationLeavesNoMarker() async throws {
        try await withPhone(session: Self.account) { phone, server in
            _ = try storeEdits(phone)
            server.hold("POST /scheduled-runs/batch")
            let start = Task { await phone.model.start() }
            try await server.holding("POST /scheduled-runs/batch")
            phone.model.signOut()
            server.release("POST /scheduled-runs/batch")
            await start.value
            #expect(phone.model.mode == .signedOut)
            #expect(!FileManager.default.fileExists(atPath: phone.cacheFolder.path))
        }
    }
}
