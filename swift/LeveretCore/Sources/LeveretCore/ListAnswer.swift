/// The items of a list from the server, and the items that the server could not read.
///
/// An unreadable item is not in the list and it is not deleted, so the phone keeps what it has for it. An item that
/// is absent and has no name in `unreadableIds` is deleted.
public struct ListAnswer<Item: Identifiable & Sendable>: Sendable where Item.ID == String {
    public let items: [Item]
    public let unreadableIds: Set<String>

    public init(_ items: [Item], unreadableIds: [String]? = nil) {
        self.init(items, unreadable: Set(unreadableIds ?? []))
    }

    private init(_ items: [Item], unreadable: Set<String>) {
        self.items = items
        unreadableIds = unreadable.subtracting(items.map(\.id))
    }

    /// This answer with each item changed by `change`.
    public func mapItems(_ change: (Item) -> Item) -> ListAnswer { ListAnswer(items.map(change), unreadable: unreadableIds) }

    /// The items with the item of `earlier` for each unreadable identifier, at its earlier place.
    public func items(keeping earlier: [Item]) -> [Item] {
        var kept = items
        for (index, item) in earlier.enumerated() where unreadableIds.contains(item.id) {
            kept.insert(item, at: min(index, kept.count))
        }
        return kept
    }
}
