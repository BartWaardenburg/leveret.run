import LeveretCore
import Testing

@Test func contentTextFollowsTheTextSizeUpToItsLimit() {
    #expect(WatchTypeScale.clamp(scaled: 24, base: 16, role: .content) == 24)
    #expect(WatchTypeScale.clamp(scaled: 60, base: 16, role: .content) == 16 * 2.2)
    #expect(WatchTypeScale.clamp(scaled: 10, base: 16, role: .content) == 16 * 0.8)
}

@Test func theHeroNumberGrowsOnlyALittle() {
    #expect(WatchTypeScale.clamp(scaled: 62, base: 62, role: .hero) == 62)
    #expect(WatchTypeScale.clamp(scaled: 120, base: 62, role: .hero) == 62 * 1.12)
    #expect(WatchTypeScale.clamp(scaled: 40, base: 62, role: .hero) == 62 * 0.9)
}

@Test func liveNumbersStayBetweenTheirLimits() {
    #expect(WatchTypeScale.clamp(scaled: 40, base: 24, role: .live) == 30)
    #expect(WatchTypeScale.clamp(scaled: 26, base: 24, role: .live) == 26)
}

@Test func aSizeThatIsNotANumberKeepsTheBase() {
    #expect(WatchTypeScale.clamp(scaled: .nan, base: 18, role: .content) == 18)
    #expect(WatchTypeScale.clamp(scaled: .infinity, base: 18, role: .hero) == 18)
    #expect(WatchTypeScale.clamp(scaled: 20, base: 0, role: .live) == 0)
}

@Test func theWidthFactorFitsLiveTextToTheCase() {
    #expect(WatchTypeScale.widthFactor(screenWidth: 205) == 1)
    #expect(WatchTypeScale.widthFactor(screenWidth: 230) == 1)
    let fortyMillimeters = WatchTypeScale.widthFactor(screenWidth: 162)
    #expect(fortyMillimeters > 0.78 && fortyMillimeters < 0.8)
    #expect(WatchTypeScale.widthFactor(screenWidth: 100) == WatchTypeScale.minimumWidthFactor)
    #expect(WatchTypeScale.widthFactor(screenWidth: 0) == 1)
    #expect(WatchTypeScale.widthFactor(screenWidth: .nan) == 1)
}

@Test func onlyLiveRolesFollowTheScreenWidth() {
    #expect(WatchTypeScale.pointSize(base: 62, scaled: 62, role: .hero, screenWidth: 162) < 62)
    #expect(WatchTypeScale.pointSize(base: 24, scaled: 24, role: .live, screenWidth: 162) < 24)
    #expect(WatchTypeScale.pointSize(base: 16, scaled: 20, role: .content, screenWidth: 162) == 20)
    #expect(WatchTypeScale.pointSize(base: 62, scaled: 200, role: .hero, screenWidth: 205) == 62 * 1.12)
}

@Test func comparisonColumnsStackAtLargeTextSizes() {
    #expect(!WatchTypeScale.stacksColumns(textSizeStep: WatchTypeScale.defaultStep, columnCount: 2))
    #expect(!WatchTypeScale.stacksColumns(textSizeStep: 5, columnCount: 2))
    #expect(WatchTypeScale.stacksColumns(textSizeStep: 6, columnCount: 2))
    #expect(!WatchTypeScale.stacksColumns(textSizeStep: 4, columnCount: 3))
    #expect(WatchTypeScale.stacksColumns(textSizeStep: 5, columnCount: 3))
    #expect(!WatchTypeScale.stacksColumns(textSizeStep: 11, columnCount: 1))
}

@Test func thePairingCodeShowsInTwoGroups() {
    #expect(WatchPairingText.grouped("7KQ4MP") == "7KQ 4MP")
    #expect(WatchPairingText.grouped("7KQ 4MP") == "7KQ 4MP")
    #expect(WatchPairingText.grouped("ABCD") == "ABCD")
}

@Test func theCodeCountsDownToItsEnd() {
    let start: Int64 = 1_000_000
    #expect(WatchPairingText.timeLeft(expiresAtMs: start + 554_000, nowMs: start) == "09:14 left")
    #expect(WatchPairingText.timeLeft(expiresAtMs: start + 1, nowMs: start) == "00:01 left")
    #expect(WatchPairingText.timeLeft(expiresAtMs: start, nowMs: start) == nil)
    #expect(WatchPairingText.timeLeft(expiresAtMs: start, nowMs: start + 5) == nil)
}

@Test func thePodStatusSplitsTheStateAndTheBattery() {
    #expect(PodConnectionState.connected(name: "Pod 71204", batteryPercent: 86).title == "Connected")
    #expect(PodConnectionState.connected(name: "Pod 71204", batteryPercent: 86).batteryText == "86%")
    #expect(PodConnectionState.connected(name: "Pod 71204", batteryPercent: nil).batteryText == "Battery --")
    #expect(PodConnectionState.scanning.title == "Scanning")
    #expect(PodConnectionState.scanning.batteryText == nil)
    #expect(PodConnectionState.none.title == "No pod")
}
