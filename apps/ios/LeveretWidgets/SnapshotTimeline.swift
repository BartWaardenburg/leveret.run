import Foundation
import LeveretCore
import WidgetKit

/// One moment of a widget timeline: the snapshot of the phone and the local day of the entry.
struct SnapshotEntry: TimelineEntry {
    let date: Date
    /// The snapshot that the phone wrote, or `nil` when the App Group holds none.
    let snapshot: SharedSnapshot?
    /// The local day of `date` as `yyyy-MM-dd`.
    let day: String

    init(date: Date, snapshot: SharedSnapshot?) {
        self.date = date
        self.snapshot = snapshot
        day = IsoDay.string(from: date)
    }

    /// An entry with the fixed sample values, for the placeholder and the widget gallery.
    static func sample(at date: Date = Date()) -> SnapshotEntry {
        SnapshotEntry(date: date, snapshot: WidgetContent.sample(today: IsoDay.string(from: date)))
    }
}

/// The timeline of both Home Screen widgets.
///
/// It reads the snapshot file of the App Group and gives one entry for now and one for each of the next 7 local
/// midnights, so the next run and the week row follow the day without a write of the phone.
/// The extension makes no network request and reads no Keychain item.
struct SnapshotTimeline: TimelineProvider {
    func placeholder(in context: Context) -> SnapshotEntry {
        .sample()
    }

    func getSnapshot(in context: Context, completion: @escaping (SnapshotEntry) -> Void) {
        if context.isPreview {
            completion(.sample())
        } else {
            completion(SnapshotEntry(date: Date(), snapshot: Self.loadSnapshot()))
        }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<SnapshotEntry>) -> Void) {
        let snapshot = Self.loadSnapshot()
        let dates = WidgetContent.timelineDates(from: Date())
        let entries = dates.map { SnapshotEntry(date: $0, snapshot: snapshot) }
        let policy: TimelineReloadPolicy = dates.last.map { .after($0) } ?? .atEnd
        completion(Timeline(entries: entries, policy: policy))
    }

    private static func loadSnapshot() -> SharedSnapshot? {
        SharedContainer.snapshotStore()?.load()
    }
}
