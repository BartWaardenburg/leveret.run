import LeveretCore
import SwiftUI

/// Account and security: the active sessions and watch credentials, the data export, and the account deletion.
struct AccountSecurityView: View {
    @Environment(LeveretPhoneModel.self) private var model
    @State private var exportURL: URL?
    @State private var isExporting = false
    @State private var showsDeletion = false
    @State private var confirmsCancel = false

    var body: some View {
        Form {
            Section {
                if model.accountSessions.isEmpty {
                    Text("No sessions loaded").foregroundStyle(Tokens.Colour.muted)
                }
                ForEach(model.accountSessions) { session in
                    SessionRow(session: session) {
                        Task { await model.revokeSession(id: session.id) }
                    }
                    .swipeActions {
                        if !session.current {
                            Button("End session", role: .destructive) {
                                Task { await model.revokeSession(id: session.id) }
                            }
                        }
                    }
                }
            } header: {
                Text("Sessions and Watch")
            } footer: {
                Text("Ended sessions sign out on next request.")
            }

            Section("Your data") {
                Button(isExporting ? "Preparing export" : "Export data", systemImage: "square.and.arrow.down") {
                    Task { await export() }
                }
                .disabled(isExporting)
                if let exportURL, model.exports.isPresent(exportURL) {
                    ShareLink(item: exportURL) {
                        Label("Share export file", systemImage: "square.and.arrow.up")
                    }
                }
                if let archives = model.exportArchives {
                    ForEach(archives.archives, id: \.self) { archive in
                        DownloadRow(item: .archive(archive), title: Self.title(archive, of: archives.archives.count))
                    }
                    if let runs = archives.oversizedRuns, !runs.isEmpty {
                        LabeledContent("Too large to download", value: Self.oversizedText(runs))
                    }
                }
            }

            Section {
                if let date = model.deletion?.scheduledDate {
                    LabeledContent("Deletion on \(DayText.dayMonthYear(date))") {
                        Image(systemName: "clock").foregroundStyle(Tokens.Colour.deepHeather)
                    }
                    Button("Cancel deletion") { confirmsCancel = true }
                } else {
                    Button("Delete account", role: .destructive) { showsDeletion = true }
                        .disabled(model.deletion == nil)
                }
            } header: {
                Text("Delete account")
            } footer: {
                Text("\(AccountDeletionStatus.graceDays)-day grace period. Cancel any time.")
            }
        }
        .scrollContentBackground(.hidden)
        .background(Tokens.Colour.canvas.ignoresSafeArea())
        .navigationTitle("Account & security")
        .task { await model.loadAccount() }
        .refreshable { await model.loadAccount() }
        .sheet(isPresented: $showsDeletion) {
            DeleteAccountSheet(onExport: export)
        }
        .confirmationDialog("Cancel account deletion?", isPresented: $confirmsCancel, titleVisibility: .visible) {
            Button("Cancel deletion") { Task { await model.cancelDeletion() } }
            Button("Keep deletion", role: .cancel) {}
        }
    }

    /// The name of an archive, as `Recordings 1 of 3`, or `Recordings` for the only one.
    static func title(_ archive: ExportArchive, of count: Int) -> String {
        count == 1 ? "Recordings" : "Recordings \(archive.index + 1) of \(count)"
    }

    private static func oversizedText(_ runs: [ExportArchives.OversizedRun]) -> String {
        // A sum of server values can pass the largest integer.
        let bytes = runs.reduce(0) { sum, run in sum.addingReportingOverflow(max(0, run.bytes)).overflow ? Int.max : sum + max(0, run.bytes) }
        return "\(runs.count) \(runs.count == 1 ? "run" : "runs"), \(OfflineMaps.size(bytes))"
    }

    private func export() async {
        isExporting = true
        exportURL = await model.exportAccount()
        isExporting = false
    }
}

/// One session: the label, the scope, the last request and the revoke action.
private struct SessionRow: View {
    let session: AccountSession
    let onRevoke: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .scaledFont(18)
                .foregroundStyle(Tokens.Colour.muted)
                .frame(width: 24)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(session.label)
                        .scaledFont(16, weight: .semibold)
                        .foregroundStyle(Tokens.Colour.ink)
                    if session.current {
                        Text("This device")
                            .scaledFont(12, weight: .semibold)
                            .foregroundStyle(Tokens.Colour.deepOlive)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Capsule().fill(Tokens.Colour.olive.opacity(0.15)))
                    }
                }
                FactLine(session.scope.title, "Last seen \(Self.lastSeen(session.lastSeenAt))")
                    .scaledFont(13)
                    .foregroundStyle(Tokens.Colour.muted)
            }
            Spacer()
            Button("End session", action: onRevoke)
                .buttonStyle(.borderless)
                .scaledFont(14, weight: .semibold)
                .tint(Tokens.Colour.deepHeather)
                .disabled(session.current)
                .accessibilityLabel("End session \(session.label)")
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    /// The watch for a watch credential, the iPhone for this device, and a key for another full session.
    private var icon: String {
        if session.scope == .watch { return "applewatch" }
        return session.current ? "iphone" : "key.horizontal"
    }

    private static func lastSeen(_ epochMs: Int64) -> String {
        Date(timeIntervalSince1970: Double(epochMs) / 1000).formatted(.relative(presentation: .named))
    }
}

/// The consequences of a deletion: the exact counts, an export first, and the 14-day schedule.
private struct DeleteAccountSheet: View {
    let onExport: () async -> Void

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var isSending = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: PhoneLayout.gutter) {
                    Text("Delete account?")
                        .displayFont(26)
                        .foregroundStyle(Tokens.Colour.ink)
                    Text("All data removed in \(AccountDeletionStatus.graceDays) days. Cancel any time.")
                        .scaledFont(15)
                        .foregroundStyle(Tokens.Colour.muted)
                    if let counts = model.deletion?.counts {
                        VStack(alignment: .leading, spacing: 10) {
                            countRow("Runs", counts.runs)
                            countRow("Routes", counts.routes)
                            countRow("Stretches", counts.stretches)
                            countRow("Shoes", counts.shoes)
                            countRow("Sessions", counts.sessions)
                        }
                        .leveretCard()
                        .accessibilityElement(children: .combine)
                        .accessibilityLabel(counts.summary)
                    }
                    GlassPill("Export data", systemImage: "square.and.arrow.down") {
                        Task {
                            await onExport()
                            dismiss()
                        }
                    }
                }
                .padding(PhoneLayout.gutter)
            }
            .leveretScreen()
            .safeAreaInset(edge: .bottom) {
                Button(role: .destructive) {
                    isSending = true
                    Task {
                        if await model.scheduleDeletion() { dismiss() }
                        isSending = false
                    }
                } label: {
                    Text(isSending ? "Scheduling" : "Delete in \(AccountDeletionStatus.graceDays) days")
                        .scaledFont(17, weight: .semibold)
                        .foregroundStyle(Tokens.Colour.canvas)
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .tint(Tokens.Colour.deepHeather)
                .disabled(isSending)
                .padding(PhoneLayout.gutter)
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.large])
    }

    private func countRow(_ label: String, _ value: Int) -> some View {
        HStack {
            Text(label).foregroundStyle(Tokens.Colour.muted)
            Spacer()
            Text("\(value)")
                .scaledFont(17, weight: .semibold)
                .foregroundStyle(Tokens.Colour.ink)
        }
        .scaledFont(15)
    }
}
