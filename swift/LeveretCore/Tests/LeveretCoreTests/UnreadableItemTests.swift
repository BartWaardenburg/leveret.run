import Foundation
import LeveretCore
import Testing

@Test func aNoticeCountsTheItemsThatTheServerCouldNotRead() {
    #expect(UnreadableItem.run.notice(0) == nil && UnreadableItem.run.notice(-1) == nil)
    #expect(UnreadableItem.run.notice(1) == "1 run cannot be read")
    #expect(UnreadableItem.stretch.notice(2) == "2 stretches cannot be read")
    #expect(UnreadableItem.setting.notice(1) == "1 critical power setting cannot be read")
    #expect(Set(UnreadableItem.allCases.compactMap { $0.notice(2) }).count == UnreadableItem.allCases.count)
}

@Test func anAnswerWithoutTheUnreadableKeysStillReads() throws {
    let old = try JSONDecoder().decode(RecordsReport.self, from: Data(#"{"year":2026,"distances":[{"distanceM":5000,"allTime":[],"currentYear":[]}]}"#.utf8))
    #expect(old.unreadableIds == nil && old.distances.first?.unreadableIds == nil)
    let new = try JSONDecoder().decode(
        RecordsReport.self,
        from: Data(#"{"year":2026,"unreadableIds":["a"],"distances":[{"distanceM":5000,"allTime":[],"currentYear":[],"unreadableIds":["b","c"]}]}"#.utf8)
    )
    #expect(new.unreadableIds == ["a"] && new.distances.first?.unreadableIds == ["b", "c"])
}
