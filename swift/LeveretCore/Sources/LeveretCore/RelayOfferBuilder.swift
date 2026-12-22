import Foundation

/// Builds the file metadata of a relayed recording from the queued bytes.
public enum RelayOfferBuilder {
    /// The offer for `entry`, or `nil` when the bytes do not decode as a recording of that run.
    ///
    /// - Parameters:
    ///   - titles: the names of the prepared runs on the watch, by prepared run identifier.
    public static func offer(
        entry: UploadQueueEntry,
        recording: Data,
        ownerId: String,
        deviceLabel: String,
        titles: [String: String]
    ) -> RecordingRelayOffer? {
        guard let decoded = try? RecordingCodec.decode(recording), decoded.header.runId == entry.runId else { return nil }
        let header = decoded.header
        let distance = decoded.samples.distanceM.last { $0 != nil }.flatMap { $0 } ?? 0
        let duration = Double(decoded.samples.elapsedSec.last ?? 0)
        return RecordingRelayOffer(
            runId: entry.runId,
            sha256: entry.sha256,
            byteCount: recording.count,
            ownerId: ownerId,
            title: title(preparedRunId: header.preparedRunId, family: header.family, titles: titles),
            distanceM: distance,
            durationSec: duration,
            startedAtMs: header.startedAt,
            deviceLabel: deviceLabel
        )
    }

    /// The name of the prepared run, or else the name of the family, or else `Run`.
    public static func title(preparedRunId: String?, family: RecordingFamily?, titles: [String: String]) -> String {
        if let preparedRunId, let name = titles[preparedRunId], !name.isEmpty { return name }
        switch family {
        case .easy: return "Easy run"
        case .reps: return "Reps"
        case .long: return "Long run"
        case .steadyHard: return "Steady hard"
        case .test: return "Test"
        case nil: return "Run"
        }
    }
}
