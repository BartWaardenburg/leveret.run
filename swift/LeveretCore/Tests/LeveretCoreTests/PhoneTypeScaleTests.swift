import LeveretCore
import Testing

@Test func eachDesignSizeScalesWithTheNearestTextStyle() {
    #expect(PhoneTypeScale.textStyle(forPointSize: 10) == .caption2)
    #expect(PhoneTypeScale.textStyle(forPointSize: 11) == .caption2)
    #expect(PhoneTypeScale.textStyle(forPointSize: 12) == .caption)
    #expect(PhoneTypeScale.textStyle(forPointSize: 13) == .footnote)
    #expect(PhoneTypeScale.textStyle(forPointSize: 15) == .subheadline)
    #expect(PhoneTypeScale.textStyle(forPointSize: 16) == .callout)
    #expect(PhoneTypeScale.textStyle(forPointSize: 17) == .body)
    #expect(PhoneTypeScale.textStyle(forPointSize: 18) == .body)
    #expect(PhoneTypeScale.textStyle(forPointSize: 22) == .title2)
    #expect(PhoneTypeScale.textStyle(forPointSize: 30) == .title)
    #expect(PhoneTypeScale.textStyle(forPointSize: 40) == .largeTitle)
}

@Test func aSizeHalfwayBetweenTwoStylesTakesTheSmallerStyle() {
    // 14 pt is 1 pt from footnote (13) and 1 pt from subheadline (15).
    #expect(PhoneTypeScale.textStyle(forPointSize: 14) == .footnote)
    // 24 pt is nearer to title2 (22) than to title (28).
    #expect(PhoneTypeScale.textStyle(forPointSize: 24) == .title2)
}

@Test func everyTextStyleMapsToItself() {
    for style in PhoneTypeScale.TextStyle.allCases {
        #expect(PhoneTypeScale.textStyle(forPointSize: style.defaultPointSize) == style)
    }
}

@Test func comparedRowsKeepTheirColumnsAtTheStandardSizes() {
    for size in PhoneTypeScale.TextSize.allCases where size < .xxxLarge {
        #expect(PhoneTypeScale.rowLayout(columnCount: 6, size: size) == .columns)
    }
    #expect(PhoneTypeScale.rowLayout(columnCount: 4, size: .xxxLarge) == .columns)
    #expect(PhoneTypeScale.rowLayout(columnCount: 5, size: .xxxLarge) == .stacked)
}

@Test func aRowWithOneValueKeepsItsColumnAtEverySize() {
    for size in PhoneTypeScale.TextSize.allCases {
        #expect(PhoneTypeScale.rowLayout(columnCount: 1, size: size) == .columns)
    }
}

@Test func comparedRowsStackAtEveryAccessibilitySize() {
    let accessibility = PhoneTypeScale.TextSize.allCases.filter(\.isAccessibilitySize)
    #expect(accessibility.count == 5)
    for size in accessibility {
        #expect(PhoneTypeScale.rowLayout(columnCount: 2, size: size) == .stacked)
        #expect(PhoneTypeScale.rowLayout(columnCount: 3, size: size) == .stacked)
    }
    #expect(!PhoneTypeScale.TextSize.xxxLarge.isAccessibilitySize)
}

@Test func weeksAreNamedByTheirIsoNumberAndTheirDays() {
    let monday = IsoDay.epochDay("2026-12-14") ?? 0
    #expect(WeekLabel.isoWeekNumber(epochDay: monday) == 51)
    #expect(WeekLabel.full(weekStart: monday) == "Week 51 (14 to 20 Dec)")
    let spansMonths = IsoDay.epochDay("2026-11-30") ?? 0
    #expect(WeekLabel.range(weekStart: spansMonths) == "30 Nov to 6 Dec")
    // 2026-12-28 to 2027-01-03 holds Thursday 31 Dec 2026, so it is week 53 of 2026.
    let yearEnd = IsoDay.epochDay("2026-12-28") ?? 0
    #expect(WeekLabel.isoWeekNumber(epochDay: yearEnd) == 53)
    #expect(WeekLabel.range(weekStart: yearEnd) == "28 Dec to 3 Jan")
    // 2027-01-04 is the Monday of week 1 of 2027.
    #expect(WeekLabel.isoWeekNumber(epochDay: IsoDay.epochDay("2027-01-04") ?? 0) == 1)
}

@Test func theFeedNamesTheRecentWeeksByTheirDistanceToToday() {
    let today = IsoDay.epochDay("2026-12-17") ?? 0
    let thisWeek = WeekLabel.weekStart(epochDay: today)
    #expect(WeekLabel.feedTitle(weekStart: thisWeek, today: today) == "This week")
    #expect(WeekLabel.feedTitle(weekStart: thisWeek - 7, today: today) == "Last week")
    #expect(WeekLabel.feedTitle(weekStart: thisWeek - 14, today: today) == "Week 49 (30 Nov to 6 Dec)")
}

@Test func runsGroupByWeekInTheOrderOfTheirFirstDay() {
    let days = ["2026-12-16", "2026-12-14", "2026-12-13", "bad", "2026-12-07", "2026-11-30"]
    let groups = WeekLabel.group(days: days)
    #expect(groups.map(\.indices) == [[0, 1], [2, 4], [5]])
    #expect(groups.map { IsoDay.string(epochDay: $0.weekStart) } == ["2026-12-14", "2026-12-07", "2026-11-30"])
}

@Test func weekTotalsShowHoursAndMinutes() {
    #expect(RunFormat.hoursMinutes(seconds: 2 * 3600 + 6 * 60) == "2h 06m")
    #expect(RunFormat.hoursMinutes(seconds: 4 * 3600 + 38 * 60 + 20) == "4h 38m")
    #expect(RunFormat.hoursMinutes(seconds: 48 * 60) == "48m")
    #expect(RunFormat.hoursMinutes(seconds: 59 * 60 + 40) == "1h 00m")
    #expect(RunFormat.hoursMinutes(seconds: -1) == "-")
}
