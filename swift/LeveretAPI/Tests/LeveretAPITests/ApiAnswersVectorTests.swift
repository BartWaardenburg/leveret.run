import Foundation
import LeveretAPI
import Testing

/// One full and one sparse answer of each endpoint. `packages/contract/test/apiAnswers.test.ts` proves
/// that the API can give each of them.
private let vectorURL = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("packages/contract/vectors/api-answers.json")

private typealias Schemas = Components.Schemas
private typealias RoundTrip = @Sendable (Data) throws -> Data

private func roundTrip<Value: Codable>(_ type: Value.Type) -> RoundTrip {
    { try JSONEncoder().encode(JSONDecoder().decode(type, from: $0)) }
}

private let answerTypes: [String: RoundTrip] = [
    "health.health": roundTrip(Operations.Health_health.Output.Ok.Body.JsonPayload.self),
    "auth.registerOptions": roundTrip(Schemas.PasskeyRegisterOptionsResponse.self),
    "auth.registerVerify": roundTrip(Schemas.AuthSessionResponse.self),
    "auth.loginOptions": roundTrip(Schemas.PasskeyLoginOptionsResponse.self),
    "auth.loginVerify": roundTrip(Schemas.AuthSessionResponse.self),
    "auth.session": roundTrip(Schemas.SessionInfoResponse.self),
    "auth.checkStatus": roundTrip(Schemas.PasskeyCheckStatus.self),
    "auth.checkOptions": roundTrip(Schemas.PasskeyCheckOptionsResponse.self),
    "auth.checkVerify": roundTrip(Schemas.PasskeyCheckVerifyResponse.self),
    "auth.logout": roundTrip(Schemas.LogoutResponse.self),
    "auth.watchCode": roundTrip(Schemas.WatchCodeResponse.self),
    "auth.watchClaim": roundTrip(Schemas.WatchClaimResponse.self),
    "auth.watchPoll": roundTrip(Schemas.WatchPollResponse.self),
    "imports.importFit": roundTrip(Schemas.ImportFitResponse.self),
    "imports.importStrava": roundTrip(Schemas.ImportStravaResponse.self),
    "runs.next": roundTrip(Schemas.PreparedRuns.self),
    "runs.uploadRecording": roundTrip(Schemas.UploadRecordingReceipt.self),
    "runs.list": roundTrip(Schemas.RunListDocument.self),
    "runs.detail": roundTrip(Schemas.RunDetailDocument.self),
    "runs.comparison": roundTrip(Schemas.RunComparisonDocument.self),
    "runs.update": roundTrip(Schemas.UpdateRunResponse.self),
    "runs.remove": roundTrip(Schemas.DeleteRunResponse.self),
    "runs.deleteEffect": roundTrip(Schemas.RunDeleteEffect.self),
    "runs.trash": roundTrip(Schemas.RunTrashDocument.self),
    "runs.restoreDeleted": roundTrip(Schemas.RestoreRunResponse.self),
    "runs.purgeDeleted": roundTrip(Schemas.PurgeRunsResponse.self),
    "runs.trim": roundTrip(Schemas.RunDetailDocument.self),
    "runs.restore": roundTrip(Schemas.RunDetailDocument.self),
    "preparedRuns.list": roundTrip(Schemas.PreparedRunSet.self),
    "workouts.list": roundTrip(Schemas.WorkoutListDocument.self),
    "workouts.catalogue": roundTrip(Schemas.WorkoutCatalogueDocument.self),
    "workouts.today": roundTrip(Schemas.TodaySuggestionDocument.self),
    "workouts.put": roundTrip(Schemas.WorkoutResponse.self),
    "workouts.remove": roundTrip(Schemas.DeleteWorkoutResponse.self),
    "scheduledRuns.list": roundTrip(Schemas.ScheduledRunListDocument.self),
    "scheduledRuns.put": roundTrip(Schemas.ScheduledRunResponse.self),
    "scheduledRuns.remove": roundTrip(Schemas.DeleteScheduledRunResponse.self),
    "scheduledRuns.batch": roundTrip(Schemas.ScheduledRunBatchResponse.self),
    "fitness.report": roundTrip(Schemas.FitnessReportDocument.self),
    "prediction.get": roundTrip(Schemas.PredictionDocument.self),
    "records.list": roundTrip(Schemas.RecordsDocument.self),
    "shoes.list": roundTrip(Schemas.ShoeListDocument.self),
    "shoes.create": roundTrip(Schemas.ShoeResponse.self),
    "shoes.update": roundTrip(Schemas.ShoeResponse.self),
    "routes.list": roundTrip(Schemas.RouteListDocument.self),
    "routes.create": roundTrip(Schemas.RouteResponse.self),
    "routes.snap": roundTrip(Schemas.SnapRouteResponse.self),
    "routes.elevation": roundTrip(Schemas.RouteElevationResponse.self),
    "routes.router": roundTrip(Schemas.RouterStatus.self),
    "routes.update": roundTrip(Schemas.RouteResponse.self),
    "routes.remove": roundTrip(Schemas.DeleteRouteResponse.self),
    "map.manifest": roundTrip(Schemas.MapManifest.self),
    "map.places": roundTrip(Schemas.MapPlacesResponse.self),
    "stretches.list": roundTrip(Schemas.StretchListDocument.self),
    "stretches.create": roundTrip(Schemas.StretchResponse.self),
    "stretches.update": roundTrip(Schemas.StretchResponse.self),
    "stretches.remove": roundTrip(Schemas.DeleteStretchResponse.self),
    "settings.get": roundTrip(Schemas.SettingsDocument.self),
    "settings.update": roundTrip(Schemas.SettingsDocument.self),
    "plan.get": roundTrip(Schemas.TrainingPlanDocument.self),
    "plan.put": roundTrip(Schemas.TrainingPlanDocument.self),
    "plan.generate": roundTrip(Schemas.GeneratePlanResponse.self),
    "account.sessions": roundTrip(Schemas.AccountSessionsDocument.self),
    "account.revokeSession": roundTrip(Schemas.RevokeSessionResponse.self),
    "account.listPasskeys": roundTrip(Schemas.AccountPasskeysDocument.self),
    "account.addPasskeyOptions": roundTrip(Schemas.AddPasskeyOptionsResponse.self),
    "account.addPasskey": roundTrip(Schemas.AccountPasskeyResponse.self),
    "account.renamePasskey": roundTrip(Schemas.AccountPasskeyResponse.self),
    "account.removePasskey": roundTrip(Schemas.RemovePasskeyResponse.self),
    "account.exportData": roundTrip(Schemas.AccountExportDocument.self),
    "account.exportArchives": roundTrip(Schemas.ExportArchivesDocument.self),
    "account.getDeletion": roundTrip(Schemas.AccountDeletionStatus.self),
    "account.scheduleDeletion": roundTrip(Schemas.AccountDeletionStatus.self),
    "account.cancelDeletion": roundTrip(Schemas.AccountDeletionStatus.self),
    "account.listMcpTokens": roundTrip(Schemas.McpTokensDocument.self),
    "account.createMcpToken": roundTrip(Schemas.CreateMcpTokenResponse.self),
    "account.revokeMcpToken": roundTrip(Schemas.RevokeMcpTokenResponse.self),
]

/// The value without its `null` keys, because the generated types leave out a key that has no value.
/// A `null` in an array keeps its place.
private func withoutNullKeys(_ value: Any) -> Any {
    if let object = value as? [String: Any] {
        return object.filter { !($0.value is NSNull) }.mapValues(withoutNullKeys)
    }
    if let array = value as? [Any] {
        return array.map(withoutNullKeys)
    }
    return value
}

private func canonical(_ value: Any) throws -> String {
    let data = try JSONSerialization.data(withJSONObject: withoutNullKeys(value), options: [.sortedKeys])
    return String(decoding: data, as: UTF8.self)
}

private func storedAnswers() throws -> [String: [Any]] {
    try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: vectorURL)) as? [String: [Any]])
}

@Test func eachEndpointHasAStoredAnswer() throws {
    #expect(try storedAnswers().keys.sorted() == answerTypes.keys.sorted())
}

/// The comparison finds a key that the generated type does not have.
@Test func eachAnswerDecodesWithItsGeneratedType() throws {
    for (name, answers) in try storedAnswers() {
        let convert = try #require(answerTypes[name], "\(name)")
        for answer in answers {
            do {
                let result = try convert(JSONSerialization.data(withJSONObject: answer))
                #expect(
                    try canonical(JSONSerialization.jsonObject(with: result)) == canonical(answer), "\(name)")
            } catch {
                Issue.record("\(name): \(error)")
            }
        }
    }
}
