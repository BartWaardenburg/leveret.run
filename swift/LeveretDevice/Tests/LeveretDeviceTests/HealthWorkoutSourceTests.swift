import Foundation
import LeveretCore
import LeveretDevice
import Testing

private let base: Int64 = 1_800_000_000_000

private func workout(_ uuid: String, bundle: String, offsetMs: Int64) -> HealthSourceRun {
    HealthSourceRun(uuid: uuid, sourceBundleId: bundle, sourceName: "App", startedAtMs: base + offsetMs, durationSec: 2400)
}

/// Runs the access steps of the Apple Health screen against a source and returns the state.
private func accessState(_ source: any HealthWorkoutSource, request: Bool) async -> HealthAccessState {
    if request { try? await source.requestAccess(writeWorkouts: true) }
    let wouldShowSheet = await source.shouldRequestAccess(writeWorkouts: true)
    let since = Date(timeIntervalSince1970: Double(base) / 1000 - 86_400)
    let count = wouldShowSheet ? nil : (try? await source.runningWorkouts(since: since))?.count
    return HealthImportPlan.accessState(isAvailable: source.isAvailable, wouldShowSheet: wouldShowSheet, workoutCount: count)
}

@Test func aSourceWithoutAppleHealthIsUnavailable() async {
    let source = FakeHealthWorkoutSource(isAvailable: false)
    #expect(await accessState(source, request: false) == .unavailable)
    await #expect(throws: HealthAccessError.notAvailable) { try await source.requestAccess(writeWorkouts: true) }
}

@Test func aSourceBeforeTheRequestIsNotAsked() async {
    #expect(await accessState(FakeHealthWorkoutSource(), request: false) == .notAsked)
}

@Test func aGrantWithWorkoutsIsConnected() async {
    let source = FakeHealthWorkoutSource(workouts: [workout("A", bundle: "com.stryd", offsetMs: 0)])
    #expect(await accessState(source, request: true) == .connected)
    #expect(source.canWriteWorkouts())
}

@Test func aRefusedReadShowsNoAccessAndTheWriteRowOff() async {
    let source = FakeHealthWorkoutSource(grantsRead: false, grantsWrite: false, workouts: [workout("A", bundle: "com.stryd", offsetMs: 0)])
    #expect(await accessState(source, request: true) == .noAccess)
    #expect(!source.canWriteWorkouts())
}

@Test func theQueryGivesTheNewestWorkoutFirstAndClassifiesThem() async throws {
    let source = FakeHealthWorkoutSource(workouts: [
        workout("old", bundle: "com.stryd", offsetMs: 0),
        workout("own", bundle: "run.leveret.app.watch", offsetMs: 3_600_000),
        workout("new", bundle: "com.garmin", offsetMs: 7_200_000),
    ])
    try await source.requestAccess(writeWorkouts: true)
    let runs = try await source.runningWorkouts(since: Date(timeIntervalSince1970: Double(base) / 1000))
    #expect(runs.map(\.uuid) == ["new", "own", "old"])
    let known = [KnownRun(runId: "r1", window: RunTimeWindow(sourceId: "fit:1", startedAtMs: base + 10_000, durationSec: 2400))]
    let classes = HealthImportPlan.classify(runs, known: known).map(\.runClass)
    #expect(classes == [.new, .ownRecording, .duplicate(runId: "r1")])
}

@MainActor
@Test func theFakeAuthorizerGivesItsAnswerAndRecordsTheRequest() async throws {
    let assertion = PasskeyAssertion(credentialId: Data([1]), clientDataJSON: Data([2]), authenticatorData: Data([3]), signature: Data([4]), userId: nil)
    let authorizer = FakePasskeyAuthorizer(assertion: .success(assertion))
    let result = try await authorizer.assert(
        challenge: Data([9]), relyingParty: "leveret.run", allowedCredentials: [], userVerification: nil, immediateOnly: true
    )
    #expect(result == assertion)
    #expect(authorizer.requests.first?.immediateOnly == true)
    await #expect(throws: PasskeyError.notAvailable("No passkey provider")) {
        try await authorizer.register(challenge: Data([9]), relyingParty: "leveret.run", userName: "iPhone", userId: Data([1]))
    }
}
