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

@Test func aLiveScreenCanLowerTheGrowthOfItsText() {
    let size = { (role: WatchTextRole, limit: Double) in
        WatchTypeScale.pointSize(base: 20, scaled: 50, role: role, screenWidth: 205, limit: limit)
    }
    #expect(size(.live, 1.25) == 25 && size(.live, 1.12) == 20 * 1.12 && size(.live, 1) == 20)
    #expect(size(.hero, 1.25) == 20 * 1.12 && size(.hero, 1) == 20)
    #expect(size(.content, 1) == 44)
    #expect(WatchTypeScale.liveLimits == WatchTypeScale.liveLimits.sorted(by: >))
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

#if canImport(CoreText)
import CoreText
import Foundation

/// The width in points of `text` in the system font with tabular figures. The system font of the watch is narrower.
private func width(_ text: String, size: Double, weight: Double, type: CTFontUIFontType = .system) -> Double {
    guard let base = CTFontCreateUIFontForLanguage(type, size, nil) else { return .infinity }
    let descriptor = CTFontDescriptorCreateWithAttributes([
        kCTFontFamilyNameAttribute: CTFontCopyFamilyName(base),
        kCTFontTraitsAttribute: [kCTFontWeightTrait: weight],
        kCTFontFeatureSettingsAttribute: [[kCTFontFeatureTypeIdentifierKey: 6, kCTFontFeatureSelectorIdentifierKey: 0]],
    ] as CFDictionary)
    let font = CTFontCreateWithFontDescriptor(descriptor, size, nil)
    let key = NSAttributedString.Key(kCTFontAttributeName as String)
    return CTLineGetTypographicBounds(CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [key: font])), nil, nil, nil)
}

/// The main numbers with their unit, and the numbers next to them that a live screen can show.
private let mainTexts = [
    ("98", "%"), ("294", "W"), ("1048", "W"), ("185", "bpm"), ("4:38", ""), ("9:59", ""), ("10:45", ""), ("59:59", ""), ("--:--", ""),
]
private let sideTexts = ["0:45", "12:40", "59:59", "1:59:59", "986", "3000", "42195", "1.23", "12.40", "26.22"]

@Test(arguments: [162.0, 176, 184, 187, 198, 205, 208, 211], [1.0, 2.5])
func aPairOfTheMainRowAlwaysFits(screenWidth: Double, textSize: Double) {
    // The margins of the live screen, and the smallest space between the two numbers.
    let space = screenWidth - 12 - 4
    let unitSize = WatchTypeScale.pointSize(base: 16, scaled: 16 * textSize, role: .live, screenWidth: screenWidth)
    for (main, unit) in mainTexts {
        let unitWidth = unit.isEmpty ? 0 : width(unit, size: unitSize, weight: 0.3, type: .userFixedPitch) + 2
        for side in sideTexts {
            let fits = WatchTypeScale.mainRowSizes.filter { sizes in
                let mainSize = WatchTypeScale.pointSize(base: sizes.main, scaled: sizes.main * textSize, role: .hero, screenWidth: screenWidth)
                let sideSize = WatchTypeScale.pointSize(base: sizes.side, scaled: sizes.side * textSize, role: .live, screenWidth: screenWidth)
                return width(main, size: mainSize, weight: 0.56) + unitWidth + width(side, size: sideSize, weight: 0.4) <= space
            }
            #expect(!fits.isEmpty, "\(main) \(unit) next to \(side)")
        }
    }
}

@Test func theMainNumberStaysTheLargerOne() {
    #expect(WatchTypeScale.mainRowSizes.allSatisfy { $0.main > $0.side * 1.5 })
    #expect(zip(WatchTypeScale.mainRowSizes, WatchTypeScale.mainRowSizes.dropFirst()).allSatisfy { $0.main >= $1.main && $0.side >= $1.side })
}
#endif
