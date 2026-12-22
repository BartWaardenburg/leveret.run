import Foundation
import Testing
@testable import Leveret

@MainActor
@Suite struct ExportFileTests {
    private func exists(_ url: URL) -> Bool { FileManager.default.fileExists(atPath: url.path) }

    @Test func aSignOutRemovesTheExportedFiles() async throws {
        try await withPhone { phone, _ in
            let model = phone.model
            await phone.signIn(as: "a")
            let archive = try #require(await model.exportAccount())
            let route = try model.exports.write(Data("Alpha route".utf8), name: "Alpha-route.gpx")
            #expect(exists(archive) && exists(route))
            model.signOut()
            #expect(!exists(archive) && !exists(route))
        }
    }

    @Test func aChangeOfAccountRemovesTheExportedFilesAndARenewalKeepsThem() async throws {
        try await withPhone { phone, _ in
            let model = phone.model
            await phone.signIn(as: "a")
            let archive = try #require(await model.exportAccount())
            await phone.signIn(as: "a")
            #expect(exists(archive))
            await phone.signIn(as: "b")
            #expect(!exists(archive))
        }
    }

    @Test func aSharedFileStaysUntilTheShareSheetCloses() async throws {
        try await withPhone { phone, _ in
            let model = phone.model
            await phone.signIn(as: "a")
            let shared = try #require(await model.exportAccount())
            phone.share.isOpen = true
            model.signOut()
            // The next export has the same name and never replaces the file in the share sheet.
            let next = try #require(await model.exportAccount())
            try await Task.sleep(for: .milliseconds(50))
            #expect(try String(contentsOf: shared, encoding: .utf8).contains(#""secret":"a""#))

            phone.share.isOpen = false
            try await eventually("removed file") { !exists(shared) }
            #expect(exists(next))
        }
    }

    @Test func aStartRemovesTheFilesOfAnEarlierLaunchAndOfAnEarlierBuild() async throws {
        try await withPhone { phone, _ in
            await phone.signIn(as: "a")
            let archive = try #require(await phone.model.exportAccount())
            let earlier = ["Alpha-route.gpx", "leveret-runs.csv", "leveret-export-2026-12-20.json"].map(phone.temporaryFolder.appendingPathComponent)
            for url in earlier { try Data("Alpha".utf8).write(to: url) }
            let other = phone.temporaryFolder.appendingPathComponent("other.json")
            try Data().write(to: other)
            await phone.relaunch()
            #expect(!exists(archive) && !earlier.contains(where: exists))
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
