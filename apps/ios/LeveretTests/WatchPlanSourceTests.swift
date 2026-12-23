import Foundation
import LeveretCore
import Testing

/// The power source of the targets on the watch comes with the plan, so a later context of the settings cannot
/// put a new source on old targets.
@Suite struct WatchPlanSourceTests {
    private func context(cpSource: String?, generatedAt: Int, watts: Int) -> Data {
        let source = cpSource.map { #""cpSource":"\#($0)","# } ?? ""
        return Data(#"""
        {"version":2,"generatedAt":\#(generatedAt),"today":"2026-12-23","cpWatts":300,\#(source)"routes":[],"runs":[
          {"id":"sr.a.1","scheduledRunId":"a","name":"Reps","date":"2999-01-01","steps":[
            {"name":"Rep","kind":"work","end":{"type":"time","seconds":60},"target":{"type":"power","minWatts":\#(watts),"maxWatts":\#(watts + 10)}}
          ]}
        ]}
        """#.utf8)
    }

    private func withLibrary(_ body: (WatchPlanLibrary, URL) async throws -> Void) async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("watch-plan-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        try await body(WatchPlanLibrary(folder: folder), folder)
    }

    private func accept(_ json: Data, at time: Int64, in library: WatchPlanLibrary) async throws -> RunPlan {
        let update = await WatchPreparedRunFiles.accept(context: json, contextMs: time, epoch: 0, kept: [], in: library)
        return try #require(update?.runs.first)
    }

    @Test func theSourceComesAndStaysWithTheTargets() async throws {
        try await withLibrary { library, folder in
            let pod = try await accept(context(cpSource: "pod", generatedAt: 1000, watts: 300), at: 1000, in: library)
            #expect(pod.targetCheck(recording: .watch).warning == "Power targets off: pod CP")
            #expect(pod.targetCheck(recording: .pod).steps == pod.steps)

            // The same file gives the same answer after a restart of the watch app.
            let restarted = try #require(WatchPreparedRunFiles.runs(WatchPlanLibrary(folder: folder).held()).first)
            #expect(restarted == pod && restarted.targetCheck(recording: .watch).reason == .scale(.pod))

            let watch = try await accept(context(cpSource: "watch", generatedAt: 2000, watts: 270), at: 2000, in: library)
            #expect(watch.targetCheck(recording: .watch).steps == watch.steps)
            #expect(watch.targetCheck(recording: .pod).reason == .scale(.watch))
        }
    }

    /// An older server sends no source, and a later one can send a source that this build does not know.
    @Test(arguments: [nil, "treadmill"])
    func anUnknownSourceKeepsTheTargets(source: String?) async throws {
        try await withLibrary { library, _ in
            let plan = try await accept(context(cpSource: source, generatedAt: 1000, watts: 300), at: 1000, in: library)
            for recording in [RecordingPowerSource.pod, .watch] {
                #expect(plan.targetCheck(recording: recording).steps == plan.steps && plan.targetCheck(recording: recording).warning == nil)
            }
        }
    }

    /// The titles of a plan with these steps. Each step takes 60 seconds and has no target.
    private func titles(_ steps: [(String, String)]) async throws -> [String] {
        let list = steps.map { name, kind in
            #"{"name":"\#(name)","kind":"\#(kind)","end":{"type":"time","seconds":60},"target":{"type":"none"}}"#
        }
        let json = Data(#"""
        {"version":2,"generatedAt":1000,"today":"2026-12-23","routes":[],"runs":[
          {"id":"sr.a.1","scheduledRunId":"a","name":"Reps","date":"2999-01-01","steps":[\#(list.joined(separator: ","))]}
        ]}
        """#.utf8)
        var titles: [String] = []
        try await withLibrary { library, _ in
            let plan = try await accept(json, at: 1000, in: library)
            titles = plan.steps.indices.map(plan.stepTitle)
            #expect(plan.stepTitle(steps.count) == "Reps")
        }
        return titles
    }

    /// The live title gives the work steps one count, also in a plan of an older server that counts each repeat.
    @Test func aWorkStepShowsItsPlace() async throws {
        let older = [
            ("Easy", "warmUp"), ("Work 1 of 2", "work"), ("Float 1 of 2", "recovery"), ("Work 2 of 2", "work"), ("Float 2 of 2", "recovery"),
            ("3 min", "work"),
        ]
        #expect(try await titles(older) == ["Easy", "Rep 1 / 3", "Float", "Rep 2 / 3", "Float", "Rep 3 / 3"])
        #expect(try await titles([("Rep", "work"), ("Float", "recovery"), ("Rep", "work")]) == ["Rep 1 / 2", "Float", "Rep 2 / 2"])
    }

    /// A runner can give single steps a count of their own. Only the full pattern of a repeat of an older server is a count to drop.
    @Test func aCountInTheNameOfASingleStepStays() async throws {
        for steps in [
            [("Hill 1 of 2", "work"), ("Hill 2 of 2", "work")],
            [("Easy", "warmUp"), ("Hill 1 of 2", "work"), ("Jog", "recovery"), ("Hill 2 of 2", "work"), ("Jog", "recovery")],
            [("Hill 1 of 2", "work"), ("Jog 1 of 2", "recovery"), ("Hill 2 of 2", "work")],
        ] {
            #expect(try await titles(steps) == steps.map(\.0))
        }
    }

    /// A runner without a critical power still gets the steps, and the watch tells why the targets are gone.
    @Test func aRunWithoutACriticalPowerKeepsItsStepsOnTheWatch() async throws {
        let json = Data(#"""
        {"version":2,"generatedAt":1000,"today":"2026-12-23","routes":[],"runs":[
          {"id":"sr.a.1","scheduledRunId":"a","name":"Reps","date":"2999-01-01","powerTargetsOff":true,"steps":[
            {"name":"Rep","kind":"work","end":{"type":"time","seconds":60},"target":{"type":"none"}}
          ]}
        ]}
        """#.utf8)
        try await withLibrary { library, _ in
            let plan = try await accept(json, at: 1000, in: library)
            #expect(plan.steps.map(\.end) == [.time(seconds: 60)])
            #expect(plan.targetCheck(recording: .pod).warning == "Power targets off: no CP")
        }
    }
}
