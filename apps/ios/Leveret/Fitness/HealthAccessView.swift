import LeveretCore
import SwiftUI

/// The Apple Health screen of Paper P1-04: the primer (frame 01), no access (frame 03), and the runs of
/// other apps that Leveret does not have.
///
/// Leveret has no import of these runs yet, so the screen lists them and uploads nothing.
struct HealthAccessView: View {
    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var isRequesting = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: PhoneLayout.gutter) {
                switch model.health.access {
                case .notAsked: primer
                case .unavailable: unavailable
                case .noAccess: noAccess
                case .connected: connected
                }
                if let message = model.health.message {
                    Text(message)
                        .scaledFont(14)
                        .foregroundStyle(Tokens.Colour.deepHeather)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(PhoneLayout.gutter)
        }
        .leveretScreen()
        .navigationTitle("Apple Health")
        .navigationBarTitleDisplayMode(.inline)
    }

    // MARK: Frame 01

    private var primer: some View {
        VStack(alignment: .leading, spacing: 20) {
            HeartTile()
            VStack(alignment: .leading, spacing: 6) {
                Text("Connect Apple Health")
                    .displayFont(28)
                    .foregroundStyle(Tokens.Colour.ink)
                Text("Shows the runs of other apps that Leveret does not have.")
                    .scaledFont(15)
                    .foregroundStyle(Tokens.Colour.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            AccessTable(title: "Leveret reads", rows: [
                ("Workouts", "Running"), ("Distance", "km"), ("Routes", "GPS"), ("Running power", "W"), ("Heart rate", "bpm"),
            ])
            AccessTable(title: "Leveret writes", rows: [("Workouts", "From Leveret Watch")])
            VStack(spacing: 8) {
                FilledCapsuleButton(title: isRequesting ? "Asking Apple Health" : "Continue") {
                    Task {
                        isRequesting = true
                        await model.bridges?.requestHealthAccess()
                        isRequesting = false
                    }
                }
                .disabled(isRequesting)
                Button("Not now") { dismiss() }
                    .scaledFont(15, weight: .semibold)
                    .tint(Tokens.Colour.ink)
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
        }
    }

    // MARK: No Apple Health

    private var unavailable: some View {
        VStack(alignment: .leading, spacing: 8) {
            StatusHeader(status: "Not available")
            Text("Apple Health is not available in this build.")
                .scaledFont(15)
                .foregroundStyle(Tokens.Colour.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .leveretCard()
    }

    // MARK: Frame 03

    private var noAccess: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 0) {
                StatusHeader(status: "No access")
                    .padding(.bottom, 8)
                AccessRow(label: "Workouts", value: "No data")
                AccessRow(label: "Running power", value: "No data")
                AccessRow(label: "Heart rate", value: "No data")
                AccessRow(label: "Workouts from Leveret Watch", value: model.health.canWriteWorkouts ? "On" : "Off", last: true)
            }
            .leveretCard()
            Text("Other apps do not sync. Watch runs still sync.")
                .scaledFont(13)
                .foregroundStyle(Tokens.Colour.muted)
            settingsLink
        }
    }

    private var settingsLink: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
            } label: {
                HStack {
                    Text("Open Health settings").scaledFont(16).foregroundStyle(Tokens.Colour.ink)
                    Spacer()
                    Image(systemName: "chevron.right").foregroundStyle(Tokens.Colour.muted).accessibilityHidden(true)
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .leveretCard()
            Text("Settings, Privacy & Security, Health, Leveret")
                .scaledFont(13)
                .foregroundStyle(Tokens.Colour.muted)
        }
    }

    // MARK: Connected

    @ViewBuilder private var connected: some View {
        VStack(alignment: .leading, spacing: 0) {
            StatusHeader(status: "Connected")
                .padding(.bottom, 8)
            AccessRow(label: "Workouts from Leveret Watch", value: model.health.canWriteWorkouts ? "On" : "Off", last: true)
        }
        .leveretCard()
        if model.mode == .demo {
            Text("The demo reads no workouts from Apple Health.")
                .scaledFont(14)
                .foregroundStyle(Tokens.Colour.muted)
        } else {
            newRunsCard
        }
        settingsLink
    }

    private var newRuns: [HealthSourceRun] {
        guard let ledger = model.health.ledger else { return [] }
        return HealthImportPlan.classify(ledger.runs.map(\.run), known: model.knownRuns)
            .compactMap { $0.runClass == .new ? $0.run : nil }
    }

    private var newRunsCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(title: "Not in Leveret", trailing: checkedText)
            let runs = newRuns
            if runs.isEmpty {
                Text(model.health.ledger == nil ? "Leveret did not read Apple Health yet." : "Leveret has each run of the last 90 days.")
                    .scaledFont(15)
                    .foregroundStyle(Tokens.Colour.muted)
            } else {
                CompareGrid {
                    CompareHeader(name: "Date", columns: Self.columns)
                    ForEach(runs) { run in
                        CompareRow(name: DayText.short(IsoDay.utcString(epochMs: run.startedAtMs)), columns: Self.columns, values: [
                            run.sourceName,
                            run.distanceM.map { "\(RunFormat.distance(meters: $0)) km" } ?? "-",
                            RunFormat.duration(seconds: run.durationSec),
                        ], strongColumn: 1)
                    }
                }
                Text("Leveret cannot import these runs yet. Nothing goes to the server.")
                    .scaledFont(13)
                    .foregroundStyle(Tokens.Colour.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button(model.health.isQuerying ? "Reading Apple Health" : "Read again") {
                Task { await model.bridges?.refreshHealth() }
            }
            .scaledFont(15, weight: .semibold)
            .tint(Tokens.Colour.deepOlive)
            .frame(minHeight: 44)
            .disabled(model.health.isQuerying)
        }
        .leveretCard()
    }

    private static let columns = ["Source", "Distance", "Time"]

    private var checkedText: String? {
        model.health.ledger.map { DayText.moment(Date(timeIntervalSince1970: Double($0.queriedAtMs) / 1000)) }
    }
}

/// The text of the Apple Health status row in the Sync and data screen.
enum HealthStatusText {
    static func status(_ access: HealthAccessState) -> String {
        switch access {
        case .notAsked: "Not connected"
        case .connected: "Connected"
        case .noAccess: "No access"
        case .unavailable: "Not available"
        }
    }
}

/// The heart on a white tile, as on the primer of the board.
private struct HeartTile: View {
    @ScaledMetric(relativeTo: .title) private var size: CGFloat = 56

    var body: some View {
        Image(systemName: "heart")
            .scaledFont(24, weight: .semibold)
            .foregroundStyle(Tokens.Colour.deepHeather)
            .frame(width: size, height: size)
            .background(RoundedRectangle(cornerRadius: 12).fill(Tokens.Colour.surface))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Tokens.Colour.line))
            .accessibilityHidden(true)
    }
}

/// The header of the Apple Health card: the name, the access kinds and the status pill.
private struct StatusHeader: View {
    let status: String

    var body: some View {
        AdaptiveRow(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Apple Health").scaledFont(17, weight: .semibold).foregroundStyle(Tokens.Colour.ink)
                Text("Read and write").scaledFont(13).foregroundStyle(Tokens.Colour.muted)
            }
            Text(status)
                .scaledFont(13, weight: .semibold)
                .foregroundStyle(Tokens.Colour.deepHeather)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(Capsule().fill(Tokens.Colour.heather.opacity(0.25)))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// A titled table of the kinds of data, with the unit or the source on the right edge.
private struct AccessTable: View {
    let title: String
    let rows: [(String, String)]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).scaledFont(14).foregroundStyle(Tokens.Colour.muted)
            VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                    AccessRow(label: row.0, value: row.1, last: index == rows.count - 1)
                }
            }
            .leveretCard(padding: 12)
        }
    }
}

/// One row with a label and a value on the right edge. The value moves under the label when both do not fit.
private struct AccessRow: View {
    let label: String
    let value: String
    var last = false

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline) {
                Text(label).foregroundStyle(Tokens.Colour.ink)
                Spacer(minLength: 12)
                Text(value).foregroundStyle(Tokens.Colour.muted)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(label).foregroundStyle(Tokens.Colour.ink)
                Text(value).foregroundStyle(Tokens.Colour.muted)
            }
        }
        .scaledFont(16)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .bottom) {
            if !last { Rectangle().fill(Tokens.Colour.line).frame(height: 1) }
        }
        .accessibilityElement(children: .combine)
    }
}

#Preview {
    NavigationStack { HealthAccessView() }.environment(LeveretPhoneModel.demo())
}
