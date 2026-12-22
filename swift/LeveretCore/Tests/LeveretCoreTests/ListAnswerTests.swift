import LeveretCore
import Testing

private struct Item: Identifiable, Equatable, Sendable { let id: String; var value = 0 }

@Test func anUnreadableItemStaysAtItsPlace() {
    let earlier = [Item(id: "a", value: 1), Item(id: "b", value: 1), Item(id: "c", value: 1)]
    let answer = ListAnswer([Item(id: "a", value: 2), Item(id: "c", value: 2)], unreadableIds: ["b", "x"])
    #expect(answer.items(keeping: earlier) == [Item(id: "a", value: 2), Item(id: "b", value: 1), Item(id: "c", value: 2)])
    #expect(ListAnswer([Item](), unreadableIds: ["c"]).items(keeping: earlier) == [Item(id: "c", value: 1)])
}

@Test func anAbsentItemWithoutANameIsDeleted() {
    #expect(ListAnswer([Item(id: "a")]).items(keeping: [Item(id: "a"), Item(id: "b")]) == [Item(id: "a")])
}

@Test func anItemOfTheAnswerWinsFromItsName() {
    let answer = ListAnswer([Item(id: "a", value: 2)], unreadableIds: ["a"])
    #expect(answer.unreadableIds.isEmpty && answer.items(keeping: [Item(id: "a", value: 1)]) == [Item(id: "a", value: 2)])
}
