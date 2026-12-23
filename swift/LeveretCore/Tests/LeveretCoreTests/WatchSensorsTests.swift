import LeveretCore
import Testing

/// Records one sample per second. The sensors of the watch send a value each 5 seconds until `last`, and then stop.
private func recording(seconds: Int, lastReading last: Int) throws -> RecordingSampleColumns {
    var sensors = WatchSensors()
    var recorder = WatchRunRecorder(
        identity: WatchRunIdentity(runId: "r", preparedRunId: nil, family: nil, powerSource: .watch, device: "Watch", startedAt: 0),
        steps: []
    )
    for second in 0..<seconds {
        let time = Double(second)
        if second <= last, second % 5 == 0 {
            sensors.heartRate.add(150, at: time)
            sensors.power.add(250, at: time)
            sensors.speed.add(3.5, at: time)
        }
        recorder.record(WatchRunSample(
            elapsedSec: time, distanceM: time * 3, powerW: sensors.power.value(at: time),
            heartRateBpm: sensors.heartRate.value(at: time), speedMps: sensors.speed.value(at: time)
        ))
    }
    return try recorder.finish().recording.samples
}

@Test func aSensorThatStopsGivesAGapInTheRecording() throws {
    let samples = try recording(seconds: 60, lastReading: 20)
    for column in [samples.heartRateBpm, samples.powerW, samples.speedMps] {
        #expect(column.prefix(36).allSatisfy { $0 != nil })
        #expect(column.dropFirst(36).allSatisfy { $0 == nil })
    }
    #expect(samples.distanceM.allSatisfy { $0 != nil })
}

@Test func aSensorThatSendsEachFiveSecondsGivesNoGap() throws {
    #expect(try recording(seconds: 60, lastReading: 60).heartRateBpm.allSatisfy { $0 == 150 })
}

@Test func anOldSpeedDoesNotEndAnAutoPause() {
    var sensors = WatchSensors()
    var detector = AutoPauseDetector()
    var changes: [Int: AutoPauseChange] = [:]
    sensors.speed.add(3.5, at: 0)
    for second in 0..<60 {
        // The GPS shows that the runner stands still, and then it stops. The watch sent its last speed before the stop.
        let gps: Double? = (10..<20).contains(second) ? 0 : nil
        if let change = detector.update(speedMps: gps ?? sensors.speed.value(at: Double(second)), at: Double(second)) { changes[second] = change }
    }
    #expect(changes == [14: .paused])
}
