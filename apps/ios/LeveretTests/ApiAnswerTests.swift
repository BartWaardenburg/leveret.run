import Foundation
import LeveretCore
import Testing
@testable import Leveret

/// The answers of `packages/contract/vectors/api-answers.json`: one full and one sparse answer of each endpoint.
///
/// The phone must read each of them, also with the keys that it does not use.
@MainActor
@Suite struct ApiAnswerTests {
    private struct Call {
        let answer: String
        let request: String
        let run: (PhoneAPI) async throws -> Void
    }

    private static let calls = [
        Call(answer: "runs.next", request: "GET /runs/next") { _ = try #require(try await $0.nextRuns()) },
        Call(answer: "runs.list", request: "GET /runs") { _ = try await $0.runs() },
        Call(answer: "runs.detail", request: "GET /runs/run") { _ = try await $0.runDetail(id: "run") },
        Call(answer: "runs.update", request: "PATCH /runs/run") {
            let run = Sample.run(id: "run", title: "Alpha")
            _ = try await $0.updateRun(id: "run", patch: RunEdit(run).patch(from: run))
        },
        Call(answer: "runs.remove", request: "DELETE /runs/run") { try await $0.deleteRun(id: "run") },
        Call(answer: "runs.trim", request: "POST /runs/run/trim") { _ = try await $0.setRange(RunTrimRange(startSec: 0, endSec: 60), ofRun: "run", baseChangeSeq: 1) },
        Call(answer: "runs.restore", request: "POST /runs/run/restore") { _ = try await $0.setRange(nil, ofRun: "run", baseChangeSeq: 1) },
        Call(answer: "auth.watchClaim", request: "POST /auth/watch/claim") { _ = try await $0.claimWatch(code: "123456") },
        Call(answer: "workouts.today", request: "POST /workouts/today") { _ = try await $0.todaySuggestions(date: Sample.today) },
        Call(answer: "scheduledRuns.list", request: "GET /scheduled-runs") { _ = try await $0.scheduledRuns(from: Sample.today, to: Sample.today) },
        Call(answer: "scheduledRuns.put", request: "PUT /scheduled-runs/") {
            _ = try await $0.write([.put(id: "run", ScheduledRunWrite(date: Sample.today, source: Sample.easy))])
        },
        Call(answer: "scheduledRuns.remove", request: "DELETE /scheduled-runs/") { _ = try await $0.write([.delete(id: "run", baseRevision: 1)]) },
        Call(answer: "scheduledRuns.batch", request: "POST /scheduled-runs/batch") {
            _ = try await $0.write([.delete(id: "run", baseRevision: 1), .delete(id: "other", baseRevision: 1)])
        },
        Call(answer: "fitness.report", request: "GET /fitness") { _ = try await $0.fitness() },
        Call(answer: "prediction.get", request: "GET /prediction") { _ = try await $0.prediction() },
        Call(answer: "records.list", request: "GET /records") { _ = try await $0.records() },
        Call(answer: "shoes.list", request: "GET /shoes") { _ = try await $0.shoes() },
        Call(answer: "preparedRuns.list", request: "GET /prepared-runs") { _ = try await $0.preparedRunSet() },
        Call(answer: "imports.importFit", request: "POST /imports/fit") { _ = try await $0.importFit(filename: "run.fit", data: Data()) },
        Call(answer: "shoes.update", request: "PATCH /shoes/") { _ = try await $0.updateShoe(id: "shoe", patch: ShoePatch()) },
        Call(answer: "routes.list", request: "GET /routes") { _ = try await $0.routes() },
        Call(answer: "routes.remove", request: "DELETE /routes/") { try await $0.deleteRoute(id: "route") },
        Call(answer: "map.manifest", request: "GET /map/manifest") { _ = try await $0.mapManifest() },
        Call(answer: "stretches.list", request: "GET /stretches") { _ = try await $0.stretches() },
        Call(answer: "settings.get", request: "GET /settings") { _ = try await $0.settings() },
        Call(answer: "settings.update", request: "PATCH /settings") { _ = try await $0.updateTimeZone("UTC") },
        Call(answer: "plan.get", request: "GET /plan") { _ = try await $0.plan() },
        Call(answer: "plan.put", request: "PUT /plan") { _ = try await $0.savePlan(TrainingPlanUpdate(changing: nil)) },
        Call(answer: "plan.generate", request: "POST /plan/generate") { _ = try await $0.generatePlan() },
        Call(answer: "account.sessions", request: "GET /account/sessions") { _ = try await $0.accountSessions() },
        Call(answer: "account.revokeSession", request: "DELETE /account/sessions/") { _ = try await $0.revokeSession(id: "session") },
        Call(answer: "account.exportArchives", request: "GET /account/export/archives") { _ = try await $0.exportArchives() },
        Call(answer: "account.getDeletion", request: "GET /account/deletion") { _ = try await $0.deletionStatus() },
        Call(answer: "account.scheduleDeletion", request: "POST /account/deletion") { _ = try await $0.scheduleDeletion() },
        Call(answer: "account.cancelDeletion", request: "DELETE /account/deletion") { _ = try await $0.cancelDeletion() },
    ]

    private static func answers() throws -> [String: [Any]] {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { url.deleteLastPathComponent() }
        let data = try Data(contentsOf: url.appendingPathComponent("packages/contract/vectors/api-answers.json"))
        return try #require(try JSONSerialization.jsonObject(with: data) as? [String: [Any]])
    }

    @Test func thePhoneReadsEachStoredAnswer() async throws {
        let server = try FakeServer()
        defer { server.stop() }
        let api = PhoneAPI(baseURL: server.baseURL, token: "token", session: FakeServer.session())
        let answers = try Self.answers()
        for call in Self.calls {
            let stored = try #require(answers[call.answer], "\(call.answer)")
            for answer in stored {
                server.storedAnswers = [call.request: try JSONSerialization.data(withJSONObject: answer)]
                do { try await call.run(api) } catch { Issue.record("\(call.answer): \(error)") }
            }
            #expect(server.count(call.request) == stored.count, "\(call.answer)")
        }
        // The library is the answer to two requests.
        for name in ["workouts.catalogue", "workouts.list"] { #expect(answers[name]?.count == 2, "\(name)") }
        for (catalogue, saved) in zip(answers["workouts.catalogue"] ?? [], answers["workouts.list"] ?? []) {
            server.storedAnswers = [
                "GET /workouts/catalogue": try JSONSerialization.data(withJSONObject: catalogue),
                "GET /workouts": try JSONSerialization.data(withJSONObject: saved),
            ]
            _ = try await api.workoutLibrary()
        }
    }
}
