import Foundation
import Testing
@testable import Leveret

@MainActor
@Suite struct ExportFileTests {
    private func exists(_ url: URL) -> Bool { FileManager.default.fileExists(atPath: url.path) }

    /// Reads the file, or `nil` for a file that is gone.
    private func text(_ url: URL) -> String? { try? String(contentsOf: url, encoding: .utf8) }

    @Test func aSignOutKeepsAFileInUseForAnHour() async throws {
        try await withPhone { phone, _ in
            let model = phone.model
            await phone.signIn(as: "a")
            let shared = try #require(await model.exportAccount())
            #expect(model.exports.isPresent(shared))
            model.signOut()
            #expect(text(shared)?.contains(#""secret":"a""#) == true)
            // No screen offers the file of the earlier account.
            #expect(!model.exports.isPresent(shared))

            phone.clock.advance(ExportFiles.lifetime - 60)
            model.exports.removeEarlier()
            #expect(exists(shared))
            phone.clock.advance(61)
            model.exports.removeEarlier()
            #expect(!exists(shared))
        }
    }

    /// The seconds that the runner sets the clock back or forward.
    @Test(arguments: [-120.0, 3700, 90_000])
    func aNewClockTimeRemovesNoFileInUse(seconds: Double) async throws {
        try await withPhone { phone, _ in
            await phone.signIn(as: "a")
            let shared = try #require(await phone.model.exportAccount())
            phone.model.signOut()
            phone.clock.set(seconds)
            phone.model.exports.removeEarlier()
            #expect(exists(shared))
            phone.clock.advance(ExportFiles.lifetime - 60)
            phone.model.exports.removeEarlier()
            #expect(exists(shared))
            phone.clock.advance(61)
            phone.model.exports.removeEarlier()
            #expect(!exists(shared))
        }
    }

    /// The seconds that the runner sets the clock back or forward before a new start of the app.
    @Test(arguments: [-7200.0, 7200, 90_000])
    func aNewClockTimeAndANewStartRemoveNoFileInUse(seconds: Double) async throws {
        try await withPhone { phone, _ in
            await phone.signIn(as: "a")
            let shared = try #require(await phone.model.exportAccount())
            phone.model.signOut()
            phone.clock.advance(60)
            phone.clock.set(seconds)
            await phone.relaunch()
            #expect(exists(shared))
            phone.clock.advance(ExportFiles.lifetime - 120)
            await phone.relaunch()
            #expect(exists(shared))
            phone.clock.advance(61)
            await phone.relaunch()
            #expect(!exists(shared))
        }
    }

    @Test func aRestartOfTheDeviceEndsEachTransfer() async throws {
        try await withPhone { phone, _ in
            await phone.signIn(as: "a")
            let shared = try #require(await phone.model.exportAccount())
            phone.model.signOut()
            phone.clock.restartDevice()
            await phone.relaunch()
            #expect(!exists(shared))
        }
    }

    @Test func theDeviceUptimeGoesForward() {
        let first = ExportFiles.deviceUptime()
        #expect(first > 0 && ExportFiles.deviceUptime() >= first)
    }

    @Test func theNextAccountWritesToAnotherFolder() async throws {
        try await withPhone { phone, _ in
            let model = phone.model
            await phone.signIn(as: "a")
            let first = try #require(await model.exportAccount())
            await phone.signIn(as: "a")
            #expect(model.exports.isPresent(first))
            await phone.signIn(as: "b")
            let second = try #require(await model.exportAccount())
            #expect(first.lastPathComponent == second.lastPathComponent && first != second)
            #expect(text(first)?.contains(#""secret":"a""#) == true && text(second)?.contains(#""secret":"b""#) == true)
            #expect(!model.exports.isPresent(first) && model.exports.isPresent(second))
        }
    }

    @Test func theAppRemovesAnEndedFolderAtItsTime() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("exports-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let exports = ExportFiles(temporaryFolder: folder, lifetime: 0.2)
        let file = try exports.write(Data("Alpha".utf8), name: "a.gpx")
        exports.accountWillChange()
        #expect(exists(file))
        try await eventually("removed file") { !exists(file) }
    }

    @Test func aLaterStartRemovesTheFilesOfAnEarlierLaunch() async throws {
        try await withPhone { phone, _ in
            await phone.signIn(as: "a")
            let archive = try #require(await phone.model.exportAccount())
            let earlier = ["Alpha-route.gpx", "leveret-runs.csv", "leveret-export-2026-12-20.json"].map(phone.temporaryFolder.appendingPathComponent)
            for url in earlier { try Data("Alpha".utf8).write(to: url) }
            let other = phone.temporaryFolder.appendingPathComponent("other.json")
            try Data().write(to: other)
            await phone.relaunch()
            #expect(!phone.model.exports.isPresent(archive))
            #expect(!earlier.contains(where: exists))
            phone.clock.advance(ExportFiles.lifetime + 1)
            await phone.relaunch()
            #expect(!exists(archive))
            #expect(exists(other))
        }
    }

    @Test func anArchiveThatArrivesAfterASignOutIsNotWritten() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            server.hold("GET /account/export")
            let export = Task { await model.exportAccount() }
            try await server.holding("GET /account/export")
            model.signOut()
            server.release("GET /account/export")
            #expect(await export.value == nil)
            #expect(phone.files(containing: #""secret":"a""#).isEmpty)
        }
    }
}
