import Foundation
import LeveretCore
import Testing

private func part(_ part: String, _ side: String? = nil, of name: String) throws -> Data {
    var url = URL(fileURLWithPath: #filePath)
    for _ in 0..<5 { url.deleteLastPathComponent() }
    let data = try Data(contentsOf: url.appendingPathComponent("packages/contract/vectors/\(name).json"))
    let document = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    var value = try #require(document[part])
    if let side { value = try #require((value as? [String: Any])?[side]) }
    return try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
}

private func decode<Value: Codable & Equatable>(_ type: Value.Type, _ data: Data) throws -> Value {
    let value = try JSONDecoder().decode(type, from: data)
    #expect(try JSONDecoder().decode(type, from: JSONEncoder().encode(value)) == value)
    return value
}

private func json(_ value: some Encodable) throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    return String(decoding: try encoder.encode(value), as: UTF8.self)
}

@Test func thePredictionDocumentsOfTheServerDecode() throws {
    let goal = try decode(PredictionDocument.self, part("withGoal", of: "prediction"))
    #expect(goal.goalRace?.name == "Goal" && goal.standard.map(\.distanceM) == [5000, 10_000, 21_097.5, 42_195])
    #expect(goal.goal?.seconds == 6121.533113151163 && goal.goal?.rangeSource == .published && goal.goal?.riegelSeconds != nil)
    #expect(goal.target?.targetSeconds == 6500 && goal.backtest.raceCount == 1)
    #expect(goal.history.last?.runId == nil && goal.history.first?.runId == "run-6")
    let open = try decode(PredictionDocument.self, part("withoutGoal", of: "prediction"))
    #expect(open.goalRace == nil && open.goal == nil && open.standard.count == 4)
    #expect(try decode(PredictionDocument.self, part("noCp", of: "prediction")).refusal == .noCp)
    #expect(try decode(PredictionDocument.self, part("tooFewRuns", of: "prediction")).refusal == .tooFewRuns)
}

@Test func theEffectOfARunFollowsTheHistory() throws {
    let document = try decode(PredictionDocument.self, part("withGoal", of: "prediction"))
    let old = PredictionEffect(distanceM: 10_000, beforeSeconds: 2, afterSeconds: 1)
    let effect = try #require(document.effect(ofRun: "run-9", on: "2026-06-10", stored: old))
    #expect(effect == PredictionEffect(distanceM: 21_097.5, beforeSeconds: 6442.730123602148, afterSeconds: 6421.396580146512))
    // The point before the first one is not in the document.
    #expect(document.effect(ofRun: "run-6", on: "2026-06-07", stored: old) == old)
    #expect(document.effect(ofRun: "run-1", on: "2026-01-07", stored: old) == old)
    // A run of these days without a point has no effect, for example after a trim.
    #expect(document.effect(ofRun: "run-x", on: "2026-06-12", stored: old) == nil)
    #expect(try decode(PredictionDocument.self, part("noCp", of: "prediction")).effect(ofRun: "run-9", on: "2026-06-10", stored: old) == nil)
}

@Test func raceDistancesHaveNames() {
    #expect([5000, 10_000, 21_097.5, 42_195].map { RaceDistance.name(meters: $0, unit: .mi) } == ["5 km", "10 km", "Half marathon", "Marathon"])
    #expect(RaceDistance.name(meters: 15_000, unit: .km) == "15 km")
}

@Test func theSuggestionsOfTheServerDecode() throws {
    let today = try decode(TodaySuggestions.self, part("suggestForToday", "response", of: "generation-api"))
    #expect(today.date == "2026-12-23" && today.candidates.map(\.workout.name) == ["15 min tempo", "45 min easy"])
    #expect(today.candidates[0].source == .template(templateId: "tempo", values: ["minutes": 15]))
    #expect(today.candidates[0].steps.count == 3 && today.candidates[0].totals.load == 42.5)
    let new = try decode(TodaySuggestions.self, part("suggestForNewRunner", "response", of: "generation-api"))
    #expect(new.candidates.allSatisfy { $0.steps.isEmpty && $0.totals.load == nil })
}

@Test func theGeneratedPlansOfTheServerDecode() throws {
    let preview = try decode(GeneratedPlan.self, part("previewPlan", "response", of: "generation-api"))
    #expect(!preview.applied && preview.added.count == 5 && !preview.changesNoRun)
    #expect(preview.weeks.map(\.phase) == [.taper, .race] && preview.weeks[0].loadAfter == 105.1 && preview.weeks[0].fitnessRise == -1.3)
    #expect(preview.plan.generation == PlanGeneration(stale: false) && preview.plan.revision == 2)
    #expect(try decode(GeneratedPlan.self, part("applyPlan", "response", of: "generation-api")).applied)
    let next = try decode(GeneratedPlan.self, part("previewNextPlan", "response", of: "generation-api"))
    #expect(next.changed.first?.after.name == "30 min easy" && next.weeks[0].kept == 1)
    #expect(next.added.count == 1 && next.removed.count == 2)
}

@Test func aPlanKeepsItsRevisionAndItsGeneration() throws {
    let plan = try #require(try decode(TrainingPlanDocument.self, part("readPlan", "response", of: "generation-api")).plan)
    #expect(plan.revision == 3 && plan.generation?.stale == true)
    // A plan from the cache of an earlier build has neither key.
    let old = #"{"goalRace":null,"blockWeeks":[],"adaptations":[],"updatedAt":1,"changeSeq":1}"#
    let cached = try JSONDecoder().decode(TrainingPlan.self, from: Data(old.utf8))
    #expect(cached.revision == nil && cached.generation == nil)
    #expect(try json(TrainingPlanUpdate(goalRace: nil, blockWeeks: [], adaptations: [], baseRevision: 3))
        == #"{"adaptations":[],"baseRevision":3,"blockWeeks":[],"goalRace":null}"#)
}

@Test func anUnlockGivesARunBackToThePlan() throws {
    struct Body: Codable, Equatable { let run: ScheduledRun }
    let run = try decode(Body.self, part("lockRun", "response", of: "generation-api")).run
    #expect(run.origin == .plan && run.isLocked && run.revision == 2)
    let unlock = try json(try #require(run.write { $0.locked = false }))
    #expect(unlock.contains(#""locked":false"#) && unlock.contains(#""baseRevision":2"#))
    // Without the key the server locks the run.
    #expect(!(try json(try #require(run.write { $0.date = "2026-12-28" })).contains("locked")))
    let own = ScheduledRun(id: "a", date: "2026-12-24", source: .saved(workoutId: "w"), workout: WorkoutTitle(name: "Easy", family: .easy), origin: .user, locked: true)
    #expect(!own.isLocked)
}

@Test func theQueueKnowsTheEditsThatTheServerDoesNotHave() {
    var queue = PlanWriteQueue()
    let write = PlanWrite([.delete(id: "a", baseRevision: 1)])
    #expect(queue.isEmpty && !queue.isSending)
    let started = queue.start(write)
    #expect(started && !queue.isEmpty && queue.isSending)
    queue.finish(write, keepsForRetry: true)
    #expect(!queue.isEmpty && !queue.isSending)
    queue.dismissFailed()
    #expect(queue.isEmpty)
}

@Test func aChangeOfTimeAgreesWithTheShownTimes() {
    #expect(RunFormat.durationChange(from: 6462.4, to: 6432.6) == "\u{2212}0:29")
    #expect(RunFormat.durationChange(from: 6300, to: 6432) == "+2:12")
    #expect(RunFormat.durationChange(from: 6300.4, to: 6299.6) == "0:00")
    #expect(RunFormat.durationChange(from: .nan, to: 1) == "-")
}
