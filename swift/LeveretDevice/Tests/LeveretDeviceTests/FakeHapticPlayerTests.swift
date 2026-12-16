import LeveretDevice
import Testing

@Test func fakeHapticPlayerKeepsThePatternsInOrder() {
    let player = FakeHapticPlayer()
    player.play(.stepChange)
    player.play(.workoutEnd)
    #expect(player.played == [.stepChange, .workoutEnd])
}
