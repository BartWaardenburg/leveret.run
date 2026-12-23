import Foundation
import LeveretCore
import Testing

private let race = GoalRace(name: "City Half", date: "2027-02-14", distanceKm: 21.0975, targetMinSec: 6200, targetMaxSec: 6400)
private let today = "2026-12-22"

private func entry(_ distance: GoalEntry.Distance, time: String, length: String = "", name: String = "") -> GoalEntry {
    var entry = GoalEntry(date: "2027-02-14")
    (entry.distance, entry.time, entry.length, entry.name) = (distance, time, length, name)
    return entry
}

@Test func anUnchangedEntryGivesTheSameRace() {
    let opened = GoalEntry(race, unit: .km)
    #expect(opened.distance == .half && opened.time == "1:45:00")
    #expect(opened.race(changing: race, today: today, unit: .km) == race)
    let trail = GoalRace(name: "Trail", date: "2027-02-14", distanceKm: 16.0934, targetMinSec: 5000, targetMaxSec: 5000)
    #expect(GoalEntry(trail, unit: .mi).length == "10")
    #expect(GoalEntry(trail, unit: .mi).race(changing: trail, today: today, unit: .mi) == trail)
}

@Test func anotherTimeKeepsTheWidthOfTheRangeAndAnotherDistanceDropsIt() {
    var changed = GoalEntry(race, unit: .km)
    changed.time = "1:40:00"
    let faster = changed.race(changing: race, today: today, unit: .km)
    #expect(faster?.targetMinSec == 5900 && faster?.targetMaxSec == 6100)
    changed.distance = .tenK
    changed.time = "44:00"
    let shorter = changed.race(changing: race, today: today, unit: .km)
    #expect(shorter?.distanceKm == 10 && shorter?.targetMinSec == 2640 && shorter?.targetMaxSec == 2640)
}

@Test(arguments: [
    (GoalEntry.Distance.half, "1:45:00", 6300), (.half, "1:45", nil), (.tenK, "44:00", 2640), (.tenK, "0:44:00", 2640), (.fiveK, "9:59", nil),
    (.half, "1:5:00", nil), (.half, "1:60:00", nil), (.half, "", nil), (.half, "-1:45:00", nil), (.marathon, "3:45:00", 13_500),
] as [(GoalEntry.Distance, String, Int?)])
func aTimeParses(distance: GoalEntry.Distance, time: String, seconds: Int?) {
    #expect(entry(distance, time: time).seconds(unit: .km) == seconds)
}

@Test func anotherLengthIsInTheUnitOfTheRunner() {
    #expect(entry(.other, time: "1:20:00", length: "10,5").meters(unit: .km) == 10_500)
    #expect(entry(.other, time: "1:20:00", length: "10").meters(unit: .mi) == 16_093.44)
    for length in ["", "0", "-3", "ten"] { #expect(entry(.other, time: "1:20:00", length: length).race(changing: nil, today: today, unit: .km) == nil) }
}

@Test func aRaceWithoutANameTakesTheNameOfItsDistance() {
    #expect(entry(.half, time: "1:45:00", name: "  ").race(changing: nil, today: today, unit: .km)?.name == "Half marathon")
    #expect(entry(.other, time: "1:20:00", length: "15").race(changing: nil, today: today, unit: .km)?.name == "15.0 km")
}

@Test func aPastDateGivesNoRace() {
    let half = entry(.half, time: "1:45:00")
    #expect(half.race(changing: nil, today: "2027-02-14", unit: .km) != nil)
    #expect(half.race(changing: nil, today: "2027-02-15", unit: .km) == nil)
}

@Test func theTitleDoesNotRepeatTheWordGoal() {
    let title = { (name: String) in GoalRace(name: name, date: "", distanceKm: 1, targetMinSec: 1, targetMaxSec: 1).title }
    #expect(title("Goal") == "Goal" && title(" goal ") == "Goal" && title("City Half") == "Goal: City Half")
}

@Test func anUpdateStartsFromTheStoredRevision() {
    let plan = TrainingPlan(goalRace: race, blockWeeks: [], adaptations: [], updatedAt: 1, changeSeq: 1, revision: 4)
    #expect(TrainingPlanUpdate(changing: plan) == TrainingPlanUpdate(goalRace: race, blockWeeks: [], adaptations: [], baseRevision: 4))
    #expect(TrainingPlanUpdate(changing: nil).baseRevision == 0)
}

@Test func onlyANewerPlanReplacesTheStoredOne() {
    let plan = { (revision: Int?) in TrainingPlan(goalRace: nil, blockWeeks: [], adaptations: [], updatedAt: 1, changeSeq: 1, revision: revision) }
    #expect(plan(3).replaces(plan(2)) && plan(3).replaces(nil) && plan(3).replaces(plan(nil)))
    #expect(!plan(2).replaces(plan(3)) && !plan(3).replaces(plan(3)))
}

@Test func aPredictionCountsOnlyForItsFacts() {
    let runs = PredictionFacts.digest(ofRuns: ["a 1", "b 2"])
    #expect(runs == PredictionFacts.digest(ofRuns: ["b 2", "a 1"]) && runs != PredictionFacts.digest(ofRuns: ["a 1"]))
    let fitted = StoredPrediction(PredictionDocument(cpWatts: 280, cpSource: .fitted, goalRace: race), runs: runs)
    let facts = PredictionFacts(goalRace: race, manualCpWatts: nil, runs: runs)
    #expect(fitted.document(for: facts)?.cpWatts == 280)
    #expect(fitted.document(for: PredictionFacts(goalRace: nil, manualCpWatts: nil, runs: runs)) == nil)
    #expect(fitted.document(for: PredictionFacts(goalRace: race, manualCpWatts: 280, runs: runs)) == nil)
    #expect(fitted.document(for: PredictionFacts(goalRace: race, manualCpWatts: nil, runs: "")) == nil)
    let manual = StoredPrediction(PredictionDocument(cpWatts: 330, cpSource: .manual, goalRace: race), runs: runs)
    #expect(manual.document(for: PredictionFacts(goalRace: race, manualCpWatts: 330, runs: runs)) != nil && manual.document(for: facts) == nil)
}

@Test(arguments: [(16.0934, 3500, "0:58:20"), (15, 3599, "0:59:59"), (16.0934, 3600, "1:00:00"), (10, 2640, "44:00"), (14.9999, 3500, nil)])
func aStoredGoalOpensAsAValidEntry(distanceKm: Double, seconds: Int, time: String?) {
    let stored = GoalRace(name: "Bridge run", date: "2027-02-14", distanceKm: distanceKm, targetMinSec: seconds, targetMaxSec: seconds)
    for unit in [DistanceUnitChoice.km, .mi] {
        let opened = GoalEntry(stored, unit: unit)
        if let time { #expect(opened.time == time) }
        #expect(opened.race(changing: stored, today: today, unit: unit) == stored)
    }
}
