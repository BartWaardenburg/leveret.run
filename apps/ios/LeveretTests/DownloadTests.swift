import Foundation
import Testing
@testable import Leveret

@MainActor
@Suite struct DownloadTests {
    private static let recordingKey = "GET /runs/alpha-run/export"
    private static let archiveKey = "GET /account/export/files"
    private static let recording = DownloadItem.recording(runId: "alpha-run")
    private static let first = ExportArchive(index: 0, runCount: 1, bytes: 400)
    /// The bytes of a file with `marker`, so a test can find the file on the disk.
    private static func zip(_ marker: String, end: Bool = true) -> Data {
        var data = Data(marker.utf8) + Data(repeating: 7, count: 400 - 22 - marker.utf8.count)
        data += end ? Data([0x50, 0x4B, 0x05, 0x06]) + Data(repeating: 0, count: 18) : Data(repeating: 7, count: 22)
        return data
    }

    private func exists(_ url: URL) -> Bool { FileManager.default.fileExists(atPath: url.path) }

    private func readyURL(_ model: LeveretPhoneModel, _ item: DownloadItem) -> URL? {
        if case let .ready(url) = model.downloadState(item) { url } else { nil }
    }

    /// Starts a download and waits until its state is not `running`.
    private func download(_ item: DownloadItem, _ model: LeveretPhoneModel) async throws {
        model.startDownload(item)
        try await eventually("the end of the download") { !model.isDownloading }
    }

    @Test func theOriginalRecordingKeepsItsNameAndItsBytes() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let bytes = Data([0x0E, 0x10, 0xFF, 0x00])
            server.storedAnswers[Self.recordingKey] = bytes
            server.headers[Self.recordingKey] = ["Content-Type": "application/vnd.ant.fit", "Content-Disposition": #"attachment; filename="tempo.fit""#]
            try await download(Self.recording, model)
            let url = try #require(readyURL(model, Self.recording))
            #expect(url.lastPathComponent == "tempo.fit")
            #expect(try Data(contentsOf: url) == bytes)
            #expect(model.exports.isPresent(url))
        }
    }

    /// The phone refuses this identifier before it sends a request.
    @Test func aDownloadThatStartsNoRequestEnds() async throws {
        try await withPhone { phone, server in
            await phone.signIn(as: "a")
            let item = DownloadItem.recording(runId: "a/b")
            try await download(item, phone.model)
            #expect(phone.model.downloadState(item) == .failed("Invalid identifier"))
            #expect(!server.requests.contains { $0.key.hasSuffix("/export") })
        }
    }

    @Test func twoRecordingsWithOneNameAreTwoFiles() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            let other = DownloadItem.recording(runId: "other")
            for (key, text) in [(Self.recordingKey, "one"), ("GET /runs/other/export", "two")] {
                server.storedAnswers[key] = Data(text.utf8)
                server.headers[key] = ["Content-Disposition": #"attachment; filename="run.fit""#]
            }
            try await download(Self.recording, model)
            try await download(other, model)
            let urls = try [Self.recording, other].map { try #require(readyURL(model, $0)) }
            #expect(try urls.map { try String(contentsOf: $0, encoding: .utf8) } == ["one", "two"])
        }
    }

    @Test func anArchiveShowsItsProgressAndItsSize() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            server.accounts["a"]?.archives = [Self.first]
            await phone.signIn(as: "a")
            await model.loadAccount()
            #expect(model.exportArchives?.archives == [Self.first])
            server.storedAnswers[Self.archiveKey] = Self.zip("ZIPMARK")
            server.splits = [Self.archiveKey]
            model.startDownload(.archive(Self.first))
            #expect(model.isDownloading)
            try await eventually("half of the archive") { model.downloadState(.archive(Self.first)) == .running(received: 200, expected: 400) }
            // A second tap starts no second download.
            model.startDownload(.archive(Self.first))
            server.release(Self.archiveKey)
            try await eventually("the archive") { !model.isDownloading }
            let url = try #require(readyURL(model, .archive(Self.first)))
            #expect(try Data(contentsOf: url) == Self.zip("ZIPMARK"))
            #expect(server.count(Self.archiveKey) == 1)
            #expect(server.requests.last { $0.key == Self.archiveKey }?.query == ["archive": "0"])
            // Another list of archives has another file.
            #expect(model.downloadState(.archive(ExportArchive(index: 0, runCount: 2, bytes: 800))) == nil)
        }
    }

    /// The server breaks the connection when it cannot read a file. The answer has no length, so only the last record shows it.
    @Test func aPartOfAnArchiveIsNoFile() async throws {
        try await withPhone { phone, server in
            await phone.signIn(as: "a")
            server.storedAnswers[Self.archiveKey] = Self.zip("ZIPMARK", end: false)
            try await download(.archive(Self.first), phone.model)
            #expect(phone.model.downloadState(.archive(Self.first)) == .failed("Archive incomplete"))
            #expect(phone.files(containing: "ZIPMARK").isEmpty)

            // The runner tries again.
            server.storedAnswers[Self.archiveKey] = Self.zip("ZIPMARK")
            try await download(.archive(Self.first), phone.model)
            #expect(readyURL(phone.model, .archive(Self.first)) != nil)
        }
    }

    @Test(arguments: [(404, "Not found"), (401, "Session expired"), (500, "Server error 500")])
    func aRefusedDownloadShowsTheReason(status: Int, reason: String) async throws {
        try await withPhone { phone, server in
            await phone.signIn(as: "a")
            server.failures[Self.recordingKey] = .status(status)
            try await download(Self.recording, phone.model)
            #expect(phone.model.downloadState(Self.recording) == .failed(reason))
        }
    }

    @Test func aCancelledDownloadLeavesNoFileAndCanStartAgain() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            server.storedAnswers[Self.recordingKey] = Data("alpha bytes".utf8)
            server.splits = [Self.recordingKey]
            model.startDownload(Self.recording)
            try await server.holding(Self.recordingKey)
            model.cancelDownload(Self.recording)
            #expect(model.downloadState(Self.recording) == nil && !model.isDownloading)
            server.splits = []
            server.release(Self.recordingKey)
            try await download(Self.recording, model)
            #expect(readyURL(model, Self.recording) != nil)
            #expect(phone.files(containing: "alpha bytes").count == 1)
        }
    }

    // MARK: A sign-out

    /// A sign-out while the archive arrives stops the download, and the next account sees nothing of it.
    @Test func aSignOutDuringADownloadLeavesNoFile() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            server.storedAnswers[Self.archiveKey] = Self.zip("ZIPMARK")
            server.splits = [Self.archiveKey]
            model.startDownload(.archive(Self.first))
            try await server.holding(Self.archiveKey)
            model.signOut()
            server.release(Self.archiveKey)
            #expect(!model.isDownloading && !model.canDownload)
            await phone.signIn(as: "b")
            #expect(model.downloadState(.archive(Self.first)) == nil)
            #expect(model.exportArchives == nil)
            #expect(phone.files(containing: "ZIPMARK").isEmpty)
        }
    }

    /// The runner signs in with another account without a sign-out, and the list of its archives does not arrive.
    @Test func anotherAccountNeverShowsTheArchivesOfTheEarlierOne() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            server.accounts["a"]?.archives = [Self.first]
            await phone.signIn(as: "a")
            await model.loadAccount()
            #expect(model.exportArchives?.archives == [Self.first])
            server.failures["GET /account/export/archives"] = .status(500)
            await phone.signIn(as: "b")
            #expect(model.exportArchives == nil)
            await model.loadAccount()
            #expect(model.exportArchives == nil)
        }
    }

    /// AirDrop reads the file after the share sheet closed, and the app cannot see the end of the transfer.
    @Test func aSignOutDuringATransferKeepsTheFileForAnHour() async throws {
        try await withPhone { phone, server in
            let model = phone.model
            await phone.signIn(as: "a")
            server.storedAnswers[Self.archiveKey] = Self.zip("ZIPMARK")
            try await download(.archive(Self.first), model)
            let shared = try #require(readyURL(model, .archive(Self.first)))
            model.signOut()
            #expect(exists(shared) && model.downloadState(.archive(Self.first)) == nil)
            #expect(!model.exports.isPresent(shared))
            phone.clock.advance(ExportFiles.lifetime - 60)
            await phone.relaunch()
            #expect(exists(shared))
            phone.clock.advance(61)
            await phone.relaunch()
            #expect(!exists(shared))
        }
    }

    @Test(arguments: [
        ("run.fit", "run.fit"), ("../../run.fit", "run.fit"), ("a/b\\c:d.fit", "d.fit"), ("..", nil), (".ended", nil), ("", nil), (nil, nil),
    ] as [(String?, String?)])
    func aFilenameOfTheServerStaysInItsFolder(name: String?, expected: String?) {
        #expect(PhoneAPI.filename(name) == expected)
    }

    @Test func theProgressNeverPassesTheAnnouncedSize() {
        #expect(DownloadRow.progressText(received: 12_000_000, expected: 340_000_000) == "12 MB of 340 MB")
        #expect(DownloadRow.progressText(received: 341_000_000, expected: 340_000_000) == "340 MB of 340 MB")
        #expect(DownloadRow.progressText(received: 12_000_000, expected: nil) == "12 MB")
    }
}
