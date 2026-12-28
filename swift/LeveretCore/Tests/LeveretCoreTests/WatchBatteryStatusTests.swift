import LeveretCore
import Testing

@Test func theChipShowsAtTwentyPercentOrLower() {
    let high = WatchBatteryStatus(level: 0.21, lowPowerMode: false)
    #expect(!high.showsChip)
    #expect(high.chipText == nil)
    let low = WatchBatteryStatus(level: 0.2, lowPowerMode: false)
    #expect(low.showsChip)
    #expect(low.chipText == "Watch 20%")
    #expect(!low.offersSaveNow)
}

@Test func theFinishHighlightShowsAtTenPercentOrLower() {
    let status = WatchBatteryStatus(level: 0.1, lowPowerMode: false)
    #expect(status.offersSaveNow)
    #expect(status.chipText == "Watch 10%")
    #expect(!WatchBatteryStatus(level: 0.11, lowPowerMode: false).offersSaveNow)
    #expect(WatchBatteryStatus(level: 0, lowPowerMode: false).offersSaveNow)
}

@Test func anUnknownLevelShowsNothing() {
    let status = WatchBatteryStatus(level: -1, lowPowerMode: false)
    #expect(status.percent == nil)
    #expect(!status.showsChip)
    #expect(!status.offersSaveNow)
    #expect(WatchBatteryStatus(level: .nan, lowPowerMode: false).percent == nil)
    #expect(WatchBatteryStatus(level: 1.4, lowPowerMode: false).percent == 100)
}

@Test func lowPowerModeTurnsTheAlwaysOnDisplayOff() {
    #expect(WatchBatteryStatus(level: 0.8, lowPowerMode: true).lowPowerText == "Low Power, AOD off")
    #expect(WatchBatteryStatus(level: 0.8, lowPowerMode: false).lowPowerText == nil)
}
