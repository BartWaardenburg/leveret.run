import LeveretCore
import Testing

private func relay(_ phase: RecordingRelayProgress.Phase, transfer: Double) -> RecordingRelayProgress {
    RecordingRelayProgress(
        runId: "run-1", title: "5 x 4 min threshold", deviceLabel: "Watch Ultra",
        distanceM: 10_400, durationSec: 3_300, phase: phase, transferFraction: transfer
    )
}

@Test func theTransferFillsTheFirstEightyPercent() {
    #expect(relay(.transferring, transfer: 0).fraction == 0)
    #expect(abs(relay(.transferring, transfer: 0.5).fraction - 0.4) < 1e-12)
    #expect(abs(relay(.transferring, transfer: 1).fraction - 0.8) < 1e-12)
}

@Test func theUploadShowsNinetyPercent() {
    #expect(relay(.uploading, transfer: 1).fraction == 0.9)
}

@Test func aStoredRecordingShowsTheFullBar() {
    #expect(relay(.stored, transfer: 1).fraction == 1)
}

@Test func aFailedRelayKeepsTheLastFraction() {
    let failedInTransfer = relay(.transferring, transfer: 0.25).moved(to: .failed)
    #expect(failedInTransfer.phase == .failed)
    #expect(abs(failedInTransfer.fraction - 0.2) < 1e-12)

    let failedInUpload = relay(.uploading, transfer: 1).moved(to: .failed)
    #expect(failedInUpload.fraction == 0.9)

    #expect(failedInUpload.moved(to: .failed).fraction == 0.9)
}

@Test func aTransferShareOutsideTheRangeIsClamped() {
    #expect(relay(.transferring, transfer: 1.5).fraction == 0.8)
    #expect(relay(.transferring, transfer: -1).fraction == 0)
    #expect(relay(.transferring, transfer: .nan).fraction == 0)
}
