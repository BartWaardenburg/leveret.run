import LeveretDevice
import Testing

@Test func fakeHapticPlayerKeepsThePatternsInOrder() {
    let player = FakeHapticPlayer()
    player.play(.stepChange)
    player.play(.workoutEnd)
    player.play(.selection)
    #expect(player.played == [.stepChange, .workoutEnd, .selection])
}

@Test func fakeHapticPlayerKeepsTheHoldPatternsInOrder() {
    let player = FakeHapticPlayer()
    player.play(.start)
    player.play(.confirmed)
    #expect(player.playedHolds == [.start, .confirmed])
    #expect(player.played.isEmpty)
}
