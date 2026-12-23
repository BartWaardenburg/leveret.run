import LeveretCore
import SwiftUI

/// The stretches in a table. A row opens the attempts of its stretch.
struct StretchTable: View {
    private static let labels = ["Length m", "Grade %", "Attempts", "PR"]

    let stretches: [StretchRecord]

    var body: some View {
        ColumnGroup {
            EqualColumnHeaders(labels: Self.labels)
            ForEach(stretches) { stretch in
                NavigationLink { StretchDetailView(stretchId: stretch.id) } label: { row(stretch) }
                    .buttonStyle(.plain)
                    .accessibilityLabel(spoken(stretch))
            }
        }
    }

    /// The ideal width of a name is zero, so a long name wraps and does not stack the columns.
    private func row(_ stretch: StretchRecord) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(stretch.name).scaledFont(15, weight: .semibold).foregroundStyle(Tokens.Colour.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(minWidth: 0, idealWidth: 0, maxWidth: .infinity, alignment: .leading)
                Sparkline(values: stretch.newestFirst.reversed().map(\.elapsedSeconds), colour: Tokens.Colour.ochre)
                    .frame(width: 64, height: 20)
            }
            ForEach(Self.notices(stretch), id: \.self) { Text($0).scaledFont(13).foregroundStyle(Tokens.Colour.muted) }
            EqualColumns(texts: [
                RunFormat.whole(stretch.distanceM),
                RunFormat.shown(stretch.avgGradePct, digits: 1),
                "\(stretch.attempts.count)",
                stretch.bestSeconds.map { RunFormat.duration(seconds: $0) } ?? "-",
            ], labels: Self.labels) { index, text in
                Text(text)
                    .scaledFont(15, weight: index == 3 ? .semibold : .regular)
                    .foregroundStyle(index == 3 ? Tokens.Colour.ink : Tokens.Colour.muted)
            }
        }
        .frame(minHeight: PhoneLayout.touchTarget)
        .contentShape(.rect)
    }

    /// What the count of attempts of a stretch leaves out.
    static func notices(_ stretch: StretchRecord) -> [String] {
        [stretch.matching?.notice, stretch.isIncomplete == true ? "Incomplete" : nil].compactMap(\.self)
    }

    /// The stretch for VoiceOver, with the units that the column headers show.
    private func spoken(_ stretch: StretchRecord) -> String {
        let best = stretch.bestSeconds.map { "PR \(RunFormat.duration(seconds: $0))" } ?? "no PR"
        let facts = [
            stretch.name, "\(RunFormat.whole(stretch.distanceM)) meters", "\(RunFormat.shown(stretch.avgGradePct, digits: 1)) percent",
            "\(stretch.attempts.count) attempts", best,
        ]
        return (facts + Self.notices(stretch)).joined(separator: ", ")
    }
}

/// All stretches of the runner, also those of no saved route. Nothing without a stretch.
struct StretchesCard: View {
    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        let stretches = model.activeStretches
        let unreadable = model.unreadableCount(.stretches)
        if !stretches.isEmpty || unreadable > 0 {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(title: "Personal stretches", trailing: "\(stretches.count)")
                UnreadableNotice(.stretch, unreadable)
                if !stretches.isEmpty { StretchTable(stretches: stretches) }
            }
            .leveretCard()
            .followsAttemptSearch()
        }
    }
}

/// One stretch: its measures, its best and mean time, and each attempt.
struct StretchDetailView: View {
    private static let columns = ["Time", "Vs 90-day avg s"]

    let stretchId: String

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var renaming: NamedItem?
    @State private var confirmsDelete = false
    /// The stretch as the question showed it. A read behind the question can bring a newer one.
    @State private var asked: StretchRecord?
    @State private var isDeleting = false

    var body: some View {
        if let stretch = model.stretches.first(where: { $0.id == stretchId }) {
            content(stretch)
        } else {
            ContentUnavailableView("Stretch removed", systemImage: "point.topleft.down.to.point.bottomright.curvepath")
        }
    }

    private func content(_ stretch: StretchRecord) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: PhoneLayout.gutter) {
                ReadoutGrid(rows: [
                    [
                        Readout(value: RunFormat.whole(stretch.distanceM), unit: "m", label: "Length"),
                        Readout(value: RunFormat.whole(stretch.elevationGainM), unit: "m", label: "Climb"),
                        Readout(value: RunFormat.shown(stretch.avgGradePct, digits: 1), unit: "%", label: "Grade"),
                    ],
                    [
                        Readout(value: time(stretch.bestSeconds), label: "Best"),
                        Readout(value: time(stretch.averageSeconds), label: "90-day avg"),
                        Readout(value: gap(stretch.bestSeconds, stretch), unit: "s", label: "Vs avg"),
                    ],
                ])
                .leveretCard()
                attempts(stretch)
            }
            .padding(PhoneLayout.gutter)
        }
        .leveretScreen()
        .followsAttemptSearch()
        .refreshable { await model.refresh() }
        .navigationTitle(stretch.name)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button("Rename", systemImage: "pencil") { renaming = .stretch(stretch) }
                    Divider()
                    Button("Delete", systemImage: "trash", role: .destructive) {
                        asked = stretch
                        confirmsDelete = true
                    }
                } label: {
                    Label("Stretch actions", systemImage: "ellipsis")
                        .labelStyle(.iconOnly)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(.rect)
                }
                .disabled(isDeleting)
                .confirmationDialog(
                    "Delete \(asked?.name ?? stretch.name)?", isPresented: $confirmsDelete, titleVisibility: .visible, presenting: asked
                ) { seen in
                    Button("Delete stretch", role: .destructive) { Task { await delete(seen) } }
                }
            }
        }
        .sheet(item: $renaming) { RenameSheet($0) }
    }

    private func attempts(_ stretch: StretchRecord) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle(title: "Attempts", trailing: "\(stretch.attempts.count)")
            ForEach(StretchTable.notices(stretch), id: \.self) {
                Text($0).scaledFont(15).foregroundStyle(Tokens.Colour.muted)
            }
            if stretch.attempts.isEmpty {
                if stretch.matching != .pending { Text("No attempts.").scaledFont(15).foregroundStyle(Tokens.Colour.muted) }
            } else {
                CompareGrid {
                    CompareHeader(name: "Date", columns: Self.columns)
                    ForEach(stretch.newestFirst) { attempt in
                        CompareRow(
                            name: date(attempt.date), columns: Self.columns,
                            values: [time(attempt.elapsedSeconds), gap(attempt.elapsedSeconds, stretch)], strongColumn: 0
                        )
                    }
                }
            }
        }
        .leveretCard()
    }

    private func delete(_ stretch: StretchRecord) async {
        isDeleting = true
        defer { isDeleting = false }
        if await model.deleteStretch(stretch) { dismiss() }
    }

    private func time(_ seconds: Double?) -> String { seconds.map { RunFormat.duration(seconds: $0) } ?? "-" }

    /// The seconds between a time and the 90-day average, with a sign.
    private func gap(_ seconds: Double?, _ stretch: StretchRecord) -> String {
        guard let seconds, let average = stretch.averageSeconds else { return "-" }
        return PlanAdaptationModel.signed(seconds - average)
    }

    /// The day of an attempt, with the year for another year than this one.
    private func date(_ day: String) -> String {
        let year = day.prefix(4)
        return DayText.dayMonth(day) + (model.today.hasPrefix(year) ? "" : " \(year)")
    }
}

private extension View {
    /// Reads the stretches again while this view shows and the server searches for attempts.
    func followsAttemptSearch() -> some View { modifier(AttemptSearch()) }
}

private struct AttemptSearch: ViewModifier {
    @Environment(LeveretPhoneModel.self) private var model

    func body(content: Content) -> some View {
        content.task(id: model.searchesAttempts) { await model.followAttemptSearch() }
    }
}
