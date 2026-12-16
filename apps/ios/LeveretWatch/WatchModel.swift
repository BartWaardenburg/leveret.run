import Foundation
import LeveretAPI
import LeveretCore
import Observation

/// The state of the watch application outside a run: the pairing, the prepared runs and the upload queue.
@MainActor
@Observable
final class WatchModel {
    /// The pairing of the watch with an account.
    enum Pairing: Equatable {
        /// The build sets no API address.
        case noServer
        /// The watch has no token.
        case unpaired
        /// The watch asks the server for a code.
        case requesting
        /// The watch shows `code` and polls the server.
        case showing(WatchPairingCode)
        /// The last pairing attempt failed with `message`.
        case failed(String)
        /// The watch has a token in the Keychain.
        case paired
    }

    /// The state of the prepared runs fetch.
    enum Fetch: Equatable {
        case idle
        case loading
        case offline
    }

    /// The state of one queued recording.
    enum UploadState: Equatable {
        case waiting
        case uploading
        /// The server refused the recording. A retry does not help.
        case refused(String)
        /// The network or the server failed. A retry can help.
        case failed
    }

    private(set) var pairing: Pairing
    private(set) var runs: [RunPlan] = []
    private(set) var fetch: Fetch = .idle
    private(set) var uploads: [UploadQueueEntry] = []
    private(set) var uploadStates: [String: UploadState] = [:]

    private let service: WatchService?
    /// The upload queue, or `nil` when the watch has no application folder.
    let queue: UploadQueue?
    private var pairingTask: Task<Void, Never>?
    private var isUploading = false

    init() {
        if let url = WatchFiles.apiBaseURL() {
            service = WatchService(serverURL: url, token: { TokenStore.read() })
            pairing = TokenStore.read() == nil ? .unpaired : .paired
        } else {
            service = nil
            pairing = .noServer
        }
        queue = WatchFiles.supportFolder().flatMap { try? UploadQueue(directory: $0.appendingPathComponent("uploads")) }
        if let cached = PreparedRunCache.load() {
            runs = cached.runs.map(RunPlan.init)
        }
        reloadUploads()
    }

    /// Asks for a pairing code and polls every 3 seconds until a runner claims it or it expires.
    func startPairing() {
        guard let service else { return }
        pairingTask?.cancel()
        pairing = .requesting
        pairingTask = Task { [weak self] in
            let code: WatchPairingCode
            do {
                code = try await service.requestPairingCode()
            } catch {
                self?.pairing = .failed(Self.message(error))
                return
            }
            self?.pairing = .showing(code)
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(3))
                if Task.isCancelled { return }
                if Date().timeIntervalSince1970 * 1000 > Double(code.expiresAt) {
                    self?.pairing = .failed("Code expired")
                    return
                }
                let status: WatchPairingStatus
                do {
                    status = try await service.pollPairing(code)
                } catch {
                    continue
                }
                switch status {
                case .pending:
                    continue
                case .expired:
                    self?.pairing = .failed("Code expired")
                    return
                case let .claimed(token):
                    guard TokenStore.save(token) else {
                        self?.pairing = .failed("Keychain refused the token")
                        return
                    }
                    self?.pairing = .paired
                    await self?.refreshRuns()
                    await self?.uploadPending()
                    return
                }
            }
        }
    }

    /// Stops the pairing poll.
    func cancelPairing() {
        pairingTask?.cancel()
        pairingTask = nil
        if case .showing = pairing { pairing = .unpaired }
        if pairing == .requesting { pairing = .unpaired }
    }

    /// Fetches the prepared runs and keeps them in the cache. Without a network the cache stays.
    func refreshRuns() async {
        guard let service, pairing == .paired else { return }
        fetch = .loading
        do {
            let document = try await service.nextRuns()
            PreparedRunCache.save(document)
            runs = document.runs.map(RunPlan.init)
            fetch = .idle
        } catch .unauthorized {
            unpair()
        } catch {
            fetch = .offline
        }
    }

    /// Adds a finished recording to the queue, then tries to upload the queue.
    func enqueue(_ run: FinishedWatchRun) async -> Bool {
        guard let queue else { return false }
        do {
            try queue.enqueue(runId: run.recording.header.runId, sha256: run.sha256, recording: run.data)
        } catch {
            return false
        }
        reloadUploads()
        await uploadPending()
        return true
    }

    /// Uploads each queued recording in order and removes it from the queue after the receipt.
    func uploadPending() async {
        guard let service, let queue, pairing == .paired, !isUploading else { return }
        isUploading = true
        defer { isUploading = false }
        reloadUploads()
        for entry in uploads {
            if case .refused = uploadStates[entry.runId] { continue }
            uploadStates[entry.runId] = .uploading
            let data: Data
            do {
                data = try queue.recording(runId: entry.runId)
            } catch {
                uploadStates[entry.runId] = .refused("Recording damaged")
                continue
            }
            do {
                switch try await service.uploadRecording(runId: entry.runId, sha256: entry.sha256, data: data) {
                case .stored:
                    try? queue.acknowledge(runId: entry.runId, sha256: entry.sha256)
                    uploadStates[entry.runId] = nil
                case .conflict:
                    uploadStates[entry.runId] = .refused("Server has another recording")
                case let .rejected(message):
                    uploadStates[entry.runId] = .refused(message)
                }
            } catch .unauthorized {
                uploadStates[entry.runId] = .failed
                unpair()
                break
            } catch {
                uploadStates[entry.runId] = .failed
                break
            }
        }
        reloadUploads()
    }

    /// Clears a refused state, so the next upload tries the entry again.
    func retry(runId: String) {
        uploadStates[runId] = nil
    }

    private func unpair() {
        TokenStore.delete()
        pairing = .unpaired
        fetch = .idle
    }

    private func reloadUploads() {
        uploads = (try? queue?.pending()) ?? []
    }

    private static func message(_ error: any Error) -> String {
        switch error as? WatchServiceError {
        case .rateLimited: return "Too many codes. Wait a minute."
        case .unauthorized: return "Not allowed"
        case .unavailable, nil: return "No connection"
        }
    }
}
