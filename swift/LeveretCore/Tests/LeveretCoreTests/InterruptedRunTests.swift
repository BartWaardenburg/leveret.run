import Foundation
import LeveretCore
import Testing

private func makeDirectory() -> URL {
    FileManager.default.temporaryDirectory
        .appendingPathComponent("interrupted-run-\(UUID().uuidString)", isDirectory: true)
}

private func identity(_ runId: String, startedAt: Int64) -> WatchRunIdentity {
    WatchRunIdentity(
        runId: runId,
        preparedRunId: "prepared-1",
        family: .reps,
        powerSource: .pod,
        device: "Apple Watch",
        startedAt: startedAt
    )
}

private let steps = [
    PreparedStep(name: "Warm-up", kind: .warmUp, end: .time(seconds: 4), target: .power(minWatts: 190, maxWatts: 220)),
    PreparedStep(name: "Rep 1", kind: .work, end: .time(seconds: 6), target: .power(minWatts: 280, maxWatts: 300)),
    PreparedStep(name: "Cool-down", kind: .coolDown, end: .button, target: .none),
]

private func sample(_ second: Int) -> WatchRunSample {
    WatchRunSample(
        elapsedSec: Double(second),
        distanceM: Double(second) * 4,
        powerW: 200 + Double(second),
        heartRateBpm: 140,
        speedMps: 4,
        cadenceSpm: 176,
        buttonPressed: second == 14
    )
}

@Test func anInterruptedRunListsItsNameAndLastSampleWithTheNewestStartFirst() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let older = try RunJournal.start(directory: root, identity: identity("run-a", startedAt: 1_000), steps: steps)
    try older.append(sample(0))
    let newer = try RunJournal.start(
        directory: root,
        identity: identity("run-b", startedAt: 2_000),
        steps: steps,
        name: "5x4m Threshold"
    )
    for second in 0..<7 {
        try newer.append(sample(second))
    }

    let runs = RunJournal.interrupted(in: root)
    #expect(runs.map(\.identity.runId) == ["run-b", "run-a"])
    let first = try #require(runs.first)
    #expect(first.name == "5x4m Threshold")
    #expect(first.sampleCount == 7)
    #expect(first.elapsedSec == 6)
    #expect(first.distanceM == 24)
    #expect(first.steps == steps)
    #expect(runs.last?.name == nil)
}

@Test func aResumedRunGivesTheSameRecordingAsARunWithoutInterruption() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let queue = UploadQueue(directory: root.appendingPathComponent("queue"))
    let journalDirectory = root.appendingPathComponent("journal")
    let runIdentity = identity("run-resume", startedAt: 3_000)

    var reference = WatchRunRecorder(identity: runIdentity, steps: steps)
    for second in 0..<16 {
        reference.record(sample(second))
    }
    let expected = try reference.finish()

    var journal: RunJournal? = try RunJournal.start(directory: journalDirectory, identity: runIdentity, steps: steps)
    for second in 0..<8 {
        try journal?.append(sample(second))
    }
    // The application stops here without a finish.
    journal = nil

    let run = try #require(RunJournal.interrupted(in: journalDirectory).first)
    let resumed = try RunJournal.resume(run)
    #expect(resumed.lastSample == sample(7))
    #expect(resumed.recorder.state.activeStepIndex == 1)
    var recorder = resumed.recorder
    for second in 8..<16 {
        recorder.record(sample(second))
        try resumed.journal.append(sample(second))
    }
    #expect(try recorder.finish().data == expected.data)

    // The journal holds the samples from before and after the resume.
    #expect(RunJournal.save(run, into: queue) == .queued(runId: runIdentity.runId))
    #expect(try queue.recording(runId: runIdentity.runId) == expected.data)
    #expect(RunJournal.interrupted(in: journalDirectory).isEmpty)
}

@Test func theAveragePowerAfterAResumeIsOfTheFullRun() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let journal = try RunJournal.start(directory: root, identity: identity("run-a", startedAt: 1_000), steps: steps)
    for second in 0..<3 { try journal.append(sample(second)) }
    let interrupted = try #require(RunJournal.interrupted(in: root).first)
    var recorder = try RunJournal.resume(interrupted, unit: .km).recorder
    #expect(recorder.averagePowerW == 201)
    _ = recorder.record(sample(3))
    #expect(recorder.averagePowerW == 201.5)
}

@Test func aResumeRemovesALineThatACrashCutShort() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let runIdentity = identity("run-cut", startedAt: 4_000)
    let journal = try RunJournal.start(directory: root, identity: runIdentity, steps: steps)
    for second in 0..<3 {
        try journal.append(sample(second))
    }
    let handle = try FileHandle(forWritingTo: journal.url)
    try handle.seekToEnd()
    try handle.write(contentsOf: Data(#"{"elapsedSec":3,"dista"#.utf8))
    try handle.close()

    let run = try #require(RunJournal.interrupted(in: root).first)
    #expect(run.sampleCount == 3)
    let resumed = try RunJournal.resume(run)
    try resumed.journal.append(sample(3))

    let after = try #require(RunJournal.interrupted(in: root).first)
    #expect(after.sampleCount == 4)
    #expect(after.elapsedSec == 3)
}

@Test func saveAsIsQueuesTheRecordingOfTheJournalAndRemovesIt() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let queue = UploadQueue(directory: root.appendingPathComponent("queue"))
    let journalDirectory = root.appendingPathComponent("journal")
    let runIdentity = identity("run-save", startedAt: 5_000)

    var reference = WatchRunRecorder(identity: runIdentity, steps: steps)
    let journal = try RunJournal.start(directory: journalDirectory, identity: runIdentity, steps: steps, name: "Easy")
    for second in 0..<5 {
        reference.record(sample(second))
        try journal.append(sample(second))
    }
    let expected = try reference.finish()

    let run = try #require(RunJournal.interrupted(in: journalDirectory).first)
    #expect(RunJournal.save(run, into: queue) == .queued(runId: runIdentity.runId))
    #expect(try queue.pending().map(\.sha256) == [expected.sha256])
    #expect(try FileManager.default.contentsOfDirectory(atPath: journalDirectory.path).isEmpty)
}

@Test func aJournalWithoutAHeaderIsNotAnInterruptedRun() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    try Data("garbage\n".utf8).write(to: root.appendingPathComponent("broken.journal"))
    _ = try RunJournal.start(directory: root, identity: identity("run-empty", startedAt: 6_000), steps: steps)

    let runs = RunJournal.interrupted(in: root)
    #expect(runs.map(\.identity.runId) == ["run-empty"])
    #expect(runs.first?.sampleCount == 0)
}

@Test func aJournalOfAnOlderBuildWithoutANameStillDecodes() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let header = #"{"identity":{"device":"Apple Watch","powerSource":"watch","runId":"run-old","startedAt":7000},"steps":[],"version":1}"#
    let line = #"{"buttonPressed":false,"distanceM":12,"elapsedSec":3}"#
    try Data("\(header)\n\(line)\n".utf8).write(to: root.appendingPathComponent("run-old.journal"))

    let run = try #require(RunJournal.interrupted(in: root).first)
    #expect(run.name == nil)
    #expect(run.sampleCount == 1)
    #expect(run.distanceM == 12)
}

@Test func aResumeKeepsACompleteLastSampleThatLostOnlyItsNewline() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let queue = UploadQueue(directory: root.appendingPathComponent("queue"))
    let journalDirectory = root.appendingPathComponent("journal")
    let runIdentity = identity("run-newline", startedAt: 8_000)

    var reference = WatchRunRecorder(identity: runIdentity, steps: steps)
    for second in 0..<3 {
        reference.record(sample(second))
    }
    let expected = try reference.finish()

    var journal: RunJournal? = try RunJournal.start(directory: journalDirectory, identity: runIdentity, steps: steps)
    try journal?.append(sample(0))
    try journal?.append(sample(1))
    let url = try #require(journal?.url)
    journal = nil
    // The crash comes after the JSON of sample 1 and before its newline.
    let handle = try FileHandle(forWritingTo: url)
    let size = try handle.seekToEnd()
    try handle.truncate(atOffset: size - 1)
    try handle.close()

    let run = try #require(RunJournal.interrupted(in: journalDirectory).first)
    #expect(run.sampleCount == 2)
    let resumed = try RunJournal.resume(run)
    #expect(resumed.lastSample == sample(1))
    try resumed.journal.append(sample(2))

    #expect(RunJournal.interrupted(in: journalDirectory).first?.sampleCount == 3)
    #expect(RunJournal.save(run, into: queue) == .queued(runId: runIdentity.runId))
    #expect(try queue.recording(runId: runIdentity.runId) == expected.data)
}

@Test func aJournalOfARunThatIsAlreadyQueuedIsRemovedInsteadOfOffered() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let queue = UploadQueue(directory: root.appendingPathComponent("queue"))
    let queuedIdentity = identity("run-queued", startedAt: 10_000)

    var reference = WatchRunRecorder(identity: queuedIdentity, steps: steps)
    var finishedJournal: RunJournal? = try RunJournal.start(
        directory: queue.journalDirectory,
        identity: queuedIdentity,
        steps: steps
    )
    for second in 0..<5 {
        reference.record(sample(second))
        try finishedJournal?.append(sample(second))
    }
    let expected = try reference.finish()
    try queue.enqueue(runId: queuedIdentity.runId, sha256: expected.sha256, recording: expected.data)
    // The application stops after the enqueue and before the removal of the journal.
    finishedJournal = nil

    let open = try RunJournal.start(
        directory: queue.journalDirectory,
        identity: identity("run-open", startedAt: 11_000),
        steps: steps
    )
    try open.append(sample(0))

    #expect(RunJournal.removeQueued(in: queue.journalDirectory, queue: queue) == [queuedIdentity.runId])
    #expect(RunJournal.interrupted(in: queue.journalDirectory).map(\.identity.runId) == ["run-open"])
    #expect(try queue.pending().map(\.sha256) == [expected.sha256])
}

private func raceSample(_ second: Int) -> WatchRunSample {
    WatchRunSample(
        elapsedSec: Double(second),
        distanceM: Double(second) * 4,
        powerW: 250,
        heartRateBpm: nil,
        speedMps: 4,
        cadenceSpm: nil,
        buttonPressed: false
    )
}

@Test func aResumedRaceClosesTheNextKilometerOnTheMovingTimeOfTheFullKilometer() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let raceIdentity = WatchRunIdentity(
        runId: "run-race",
        preparedRunId: nil,
        family: nil,
        powerSource: .watch,
        device: "Apple Watch",
        startedAt: 12_000
    )
    var journal: RunJournal? = try RunJournal.start(directory: root, identity: raceIdentity, steps: [], name: "Half Marathon")
    for second in 0...990 {
        try journal?.append(raceSample(second))
    }
    // The runner snaps to the 4 km marker at 3,960 m measured.
    try journal?.appendCourseOffset(40)
    for second in 991...1200 {
        try journal?.append(raceSample(second))
    }
    // The application stops at 4,800 m measured after 1,200 seconds.
    journal = nil

    let resumed = try RunJournal.resume(try #require(RunJournal.interrupted(in: root).first))
    #expect(resumed.courseOffsetM == 40)
    var splitter = resumed.splitter
    #expect(splitter.splits.map(\.number) == [1, 2, 3, 4])
    let fourth = 990 + 40.0 / 44.0
    for second in 1201...1260 {
        splitter.record(elapsedSec: Double(second), distanceM: Double(second) * 4 + 40, powerW: 250)
    }
    let split = try #require(splitter.lastSplit)
    #expect(split.number == 5)
    #expect(abs(split.durationSec - (1240 - fourth)) < 1e-9)
    #expect(split.averagePowerW == 250)
}

private func powerSample(_ second: Int, hasPower: Bool) -> WatchRunSample {
    WatchRunSample(
        elapsedSec: Double(second),
        distanceM: Double(second) * 4,
        powerW: hasPower ? 250 : nil,
        heartRateBpm: 140,
        speedMps: 4,
        cadenceSpm: 176,
        buttonPressed: false
    )
}

@Test func aResumeKeepsAClosedPowerGapOfTenSeconds() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let journal = try RunJournal.start(directory: root, identity: identity("run-gap", startedAt: 1_000), steps: [])
    // The pod sends power to 10 seconds, nothing to 20 seconds, then power again.
    for second in 0..<30 {
        try journal.append(powerSample(second, hasPower: second <= 13 || second >= 20))
        if second == 14 { try journal.appendPowerGap(start: 10, end: nil) }
        if second == 20 { try journal.appendPowerGap(start: 10, end: 20) }
    }

    let resumed = try RunJournal.resume(try #require(RunJournal.interrupted(in: root).first))
    #expect(resumed.powerGaps == [PowerGap(start: 10, length: 10)])
    #expect(resumed.openPowerGapStart == nil)
    #expect(resumed.movingSeconds == 30)
    #expect(resumed.recorder.sampleCount == 30)
    var tracker = resumed.powerGapTracker()
    #expect(tracker.totalGapSeconds(at: resumed.movingSeconds) == 10)
    #expect(tracker.openGap(at: resumed.movingSeconds) == nil)
    tracker.record(at: 31)
    #expect(tracker.totalGapSeconds == 10)
}

@Test func aResumeKeepsAPowerGapThatWasOpenAtTheInterruption() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let journal = try RunJournal.start(directory: root, identity: identity("run-open-gap", startedAt: 1_000), steps: [])
    // The pod sends power to 10 seconds. The application stops at 19 seconds, while the gap is open.
    for second in 0..<20 {
        try journal.append(powerSample(second, hasPower: second <= 13))
        if second == 14 { try journal.appendPowerGap(start: 10, end: nil) }
    }

    let resumed = try RunJournal.resume(try #require(RunJournal.interrupted(in: root).first))
    #expect(resumed.powerGaps.isEmpty)
    #expect(resumed.openPowerGapStart == 10)
    var tracker = resumed.powerGapTracker()
    #expect(resumed.movingSeconds == 20)
    #expect(tracker.openGap(at: resumed.movingSeconds) == 10)
    #expect(tracker.totalGapSeconds(at: resumed.movingSeconds) == 10)
    #expect(tracker.record(at: 22) == PowerGap(start: 10, length: 12))
}

@Test func aResumeKeepsTheDistanceSourceOfTheStart() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    let watchPower = WatchRunIdentity(
        runId: "run-watch-power",
        preparedRunId: nil,
        family: .easy,
        powerSource: .watch,
        device: "Apple Watch",
        startedAt: 1_000
    )
    let journal = try RunJournal.start(directory: root, identity: watchPower, steps: [], distanceSource: .pod)
    try journal.append(sample(0))

    let resumed = try RunJournal.resume(try #require(RunJournal.interrupted(in: root).first))
    #expect(resumed.recorder.identity.powerSource == .watch)
    #expect(resumed.distanceSource == .pod)
}

@Test func aJournalOfAnOlderBuildResumesWithoutADistanceSourceOrGaps() throws {
    let root = makeDirectory()
    defer { try? FileManager.default.removeItem(at: root) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let header = #"{"identity":{"device":"Apple Watch","powerSource":"pod","runId":"run-older","startedAt":7000},"steps":[],"version":1}"#
    let line = #"{"buttonPressed":false,"distanceM":12,"elapsedSec":3}"#
    try Data("\(header)\n\(line)\n".utf8).write(to: root.appendingPathComponent("run-older.journal"))

    let resumed = try RunJournal.resume(try #require(RunJournal.interrupted(in: root).first))
    #expect(resumed.distanceSource == nil)
    #expect(resumed.powerGaps.isEmpty)
    #expect(resumed.openPowerGapStart == nil)
    #expect(resumed.powerGapTracker().lastReading == 4)
}

@Suite struct InterruptedRouteTests {
    private func identity(timeZone: String?) -> WatchRunIdentity {
        WatchRunIdentity(
            runId: "run-route", preparedRunId: "sr.week-52-wed.3", family: nil, powerSource: .watch, device: "Apple Watch",
            startedAt: 1_797_408_000_000, timeZone: timeZone
        )
    }

    @Test func anInterruptedRunKeepsItsRouteItsZoneAndItsPositions() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("route-journal-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }
        let route = WatchRouteFile(routeId: "route_heath", hash: "d1783bdef45cfcee")
        let journal = try RunJournal.start(directory: directory, identity: identity(timeZone: "Europe/Amsterdam"), steps: [], route: route)
        try journal.append(WatchRunSample(elapsedSec: 0, distanceM: 0, lat: 52, lon: 5))
        try journal.append(WatchRunSample(elapsedSec: 1, distanceM: 3))
        try journal.append(WatchRunSample(elapsedSec: 2, distanceM: 6, lat: 52.0001, lon: 5))
        let run = try #require(RunJournal.interrupted(in: directory).first)
        #expect(run.route == route)
        #expect(run.identity.timeZone == "Europe/Amsterdam")
        #expect(try RunJournal.resume(run).positions == [
            RunPosition(elapsedSec: 0, point: GeoPoint(lat: 52, lon: 5)), RunPosition(elapsedSec: 2, point: GeoPoint(lat: 52.0001, lon: 5)),
        ])
    }

    @Test func aJournalOfABuildWithoutRoutesOpens() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("old-journal-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }
        let journal = try RunJournal.start(directory: directory, identity: identity(timeZone: nil), steps: [])
        try journal.append(WatchRunSample(elapsedSec: 0, distanceM: 0))
        let text = try String(contentsOf: journal.url, encoding: .utf8)
        #expect(!text.contains("routeId") && !text.contains("timeZone"))
        let run = try #require(RunJournal.interrupted(in: directory).first)
        #expect(run.route == nil)
        #expect(run.identity.timeZone == nil)
    }

    /// Changes the header of a new journal, and returns the run that the watch finds.
    private func run(afterHeaderEdit edit: (inout [String: Any]) -> Void) throws -> (run: InterruptedRun, queue: UploadQueue) {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("damaged-\(UUID().uuidString)")
        let step = PreparedStep(name: "Warm-up", kind: .warmUp, end: .time(seconds: 4), target: .none)
        let journal = try RunJournal.start(
            directory: directory, identity: identity(timeZone: "Europe/Amsterdam"), steps: [step], name: "Reps",
            route: WatchRouteFile(routeId: "route_heath", hash: "d1783bdef45cfcee")
        )
        try journal.append(WatchRunSample(elapsedSec: 0, distanceM: 0))
        try journal.append(WatchRunSample(elapsedSec: 1, distanceM: 3))
        var lines = try String(contentsOf: journal.url, encoding: .utf8).split(separator: "\n").map(String.init)
        var header = try #require(try JSONSerialization.jsonObject(with: Data(lines[0].utf8)) as? [String: Any])
        edit(&header)
        lines[0] = String(decoding: try JSONSerialization.data(withJSONObject: header), as: UTF8.self)
        try Data((lines.joined(separator: "\n") + "\n").utf8).write(to: journal.url)
        let run = try #require(RunJournal.interrupted(in: directory).first)
        return (run, UploadQueue(directory: directory.appendingPathComponent("queue")))
    }

    @Test(arguments: ["routeId", "routeHash", "name", "steps", "distanceSource"])
    func aDamagedPlanFieldOfTheHeaderNeverHidesTheRun(key: String) throws {
        let (run, queue) = try run { $0[key] = 12 }
        #expect(run.sampleCount == 2)
        if key.hasPrefix("route") { #expect(run.route == nil) }
        #expect(RunJournal.save(run, into: queue) == .queued(runId: "run-route"))
    }

    @Test(arguments: ["preparedRunId", "family", "timeZone"])
    func aDamagedPlanFieldOfTheIdentityNeverHidesTheRun(key: String) throws {
        let (run, queue) = try run { header in
            var identity = header["identity"] as? [String: Any] ?? [:]
            identity[key] = 12
            header["identity"] = identity
        }
        #expect(run.sampleCount == 2)
        #expect(run.route != nil)
        #expect(RunJournal.save(run, into: queue) == .queued(runId: "run-route"))
    }

    /// The server refuses a header with an empty time zone, so such a zone must not go into the recording.
    @Test(arguments: ["", "Mars/Olympus"])
    func anUnknownTimeZoneIsNoTimeZone(zone: String) throws {
        let run = try run { header in
            var identity = header["identity"] as? [String: Any] ?? [:]
            identity["timeZone"] = zone
            header["identity"] = identity
        }.run
        #expect(run.identity.timeZone == nil)
    }

    @Test func theJournalKeepsTheAccuracyAndADamagedOneKeepsTheSample() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("accuracy-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }
        let journal = try RunJournal.start(directory: directory, identity: identity(timeZone: nil), steps: [])
        try journal.append(WatchRunSample(elapsedSec: 0, distanceM: 0, lat: 52, lon: 5, horizontalAccuracyM: 45))
        try journal.append(WatchRunSample(elapsedSec: 1, distanceM: 3, lat: 52, lon: 5))
        var text = try String(contentsOf: journal.url, encoding: .utf8)
        text += #"{"buttonPressed":false,"distanceM":6,"elapsedSec":2,"horizontalAccuracyM":[],"lat":52,"lon":5}"# + "\n"
        try Data(text.utf8).write(to: journal.url)
        let resumed = try RunJournal.resume(try #require(RunJournal.interrupted(in: directory).first))
        #expect(resumed.positions.map(\.accuracyM) == [45, nil, nil])
        #expect(resumed.lastSample?.elapsedSec == 2)
    }
}

@Suite struct InterruptedRunChoiceTests {
    private func run(_ id: String, samples: Int) -> InterruptedRun {
        InterruptedRun(
            url: URL(fileURLWithPath: "/made/\(id).journal"), identity: identity(id, startedAt: 1), steps: steps, name: "Reps",
            sampleCount: samples, elapsedSec: 60, distanceM: 200, route: WatchRouteFile(routeId: "r", hash: "d1783bdef45cfcee")
        )
    }

    @Test(arguments: [WatchPhoneAccount.Presence.owner, .signedOut])
    func theNewestRunWithASampleWaitsForTheRunner(phone: WatchPhoneAccount.Presence) {
        let choice = InterruptedRunChoice([run("empty", samples: 0), run("new", samples: 9), run("old", samples: 9)], phone: phone)
        #expect(choice.offered?.identity.runId == "new")
        #expect(choice.saved.map(\.identity.runId) == ["empty", "old"])
    }

    @Test func withAnotherAccountOnThePhoneEachRunGoesToTheQueue() {
        let choice = InterruptedRunChoice([run("new", samples: 9), run("old", samples: 9)], phone: .other)
        #expect(choice.offered == nil)
        #expect(choice.saved.map(\.identity.runId) == ["new", "old"])
    }

    @Test func aRunWithoutNamesKeepsItsNumbersAndItsFile() {
        let hidden = run("new", samples: 9).withoutNames
        #expect(hidden.name == nil && hidden.route == nil)
        #expect(hidden.elapsedSec == 60 && hidden.sampleCount == 9 && hidden.url.lastPathComponent == "new.journal")
    }
}

@Suite struct InterruptedOfferTests {
    private func sampleRun() -> InterruptedRun {
        InterruptedRun(
            url: URL(fileURLWithPath: "/made/new.journal"), identity: identity("new", startedAt: 1), steps: steps, name: "Reps",
            sampleCount: 9, elapsedSec: 60, distanceM: 200, route: WatchRouteFile(routeId: "r", hash: "d1783bdef45cfcee")
        )
    }

    @Test func aResumeThatStartsClearsTheOffer() {
        let run = sampleRun()
        var offer = InterruptedOffer.offered(run)
        offer.beginResume()
        offer.endResume(started: true)
        #expect(offer == .none)
        #expect(offer.run == nil)
    }

    @Test func aResumeThatFailsOffersTheSameRunAgain() {
        let run = sampleRun()
        var offer = InterruptedOffer.offered(run)
        offer.beginResume()
        offer.endResume(started: false)
        #expect(offer == .offered(run))
        #expect(offer.run == run)
    }

    @Test func endResumeWithoutBeginResumeChangesNothing() {
        let run = sampleRun()
        var offered = InterruptedOffer.offered(run)
        offered.endResume(started: true)
        #expect(offered == .offered(run))

        var empty = InterruptedOffer.none
        empty.endResume(started: false)
        #expect(empty == .none)
    }

    @Test func theOfferedRunIsNilWhileAResumeRuns() {
        let run = sampleRun()
        var offer = InterruptedOffer.offered(run)
        #expect(offer.run == run)
        offer.beginResume()
        #expect(offer == .resuming(run))
        #expect(offer.run == nil)
    }
}
