import LeveretCore
import SwiftUI

/// Account and security: the active sessions and watch credentials, the data export, and the account deletion.
struct AccountSecurityView: View {
    @Environment(LeveretPhoneModel.self) private var model
    @State private var exportURL: URL?
    @State private var page = UUID()
    @State private var showsDeletion = false
    @State private var confirmsCancel = false
    /// `true` after the runner cancelled the deletion on this screen.
    @State private var isCancelled = false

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
                }
            } header: {
                Text("Sessions and Watch")
            }

            Section("Your data") {
                Button(model.isExporting ? "Preparing export" : "Export data", systemImage: "square.and.arrow.down") {
                    Task { await export(on: page) }
                }
                .labelStyle(.iconWhenRoomy)
                .disabled(model.isExporting)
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
                        .confirmationDialog("Cancel account deletion?", isPresented: $confirmsCancel, titleVisibility: .visible) {
                            Button("Cancel deletion") { Task { isCancelled = await model.cancelDeletion() } }
                            Button("Keep deletion", role: .cancel) {}
                        }
                } else {
                    if isCancelled, !model.isSchedulingDeletion { Label("Deletion cancelled", systemImage: "checkmark").foregroundStyle(Tokens.Colour.olive) }
                    if isCancelled, model.watch == nil, model.watchLink.autoPairDeclined {
                        NavigationLink { WatchPairingView() } label: { Label("Pair the watch again", systemImage: "applewatch") }
                    }
                    // The request can still be on its way after the runner closed the sheet.
                    Button(model.isSchedulingDeletion ? "Scheduling deletion" : "Delete account", role: .destructive) { showsDeletion = true }
                        .disabled(model.deletion == nil || model.isSchedulingDeletion)
                }
            } header: {
                Text("Delete account")
            }
        }
        .scrollContentBackground(.hidden)
        .background(Tokens.Colour.canvas.ignoresSafeArea())
        .navigationTitle("Account & security")
        .passkeyPage(page)
        .task { await model.loadAccount() }
        .refreshable { await model.loadAccount() }
        .sheet(isPresented: $showsDeletion) {
            DeleteAccountSheet(onExport: export)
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

    /// Exports the account data for a button on `page`. Without a new file, the last one stays.
    private func export(on page: UUID) async -> Bool {
        guard let url = await model.exportAccount(on: page) else { return false }
        exportURL = url
        return true
    }
}

/// One session: the label, the scope, the last request and the revoke action.
private struct SessionRow: View {
    let session: AccountSession
    let onRevoke: () -> Void

    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var confirms = false

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 8) {
                    texts
                    endButton
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                HStack(spacing: 12) {
                    Image(systemName: icon)
                        .scaledFont(18)
                        .foregroundStyle(Tokens.Colour.muted)
                        .frame(width: 24)
                        .accessibilityHidden(true)
                    texts
                    Spacer(minLength: 0)
                    endButton.fixedSize()
                }
            }
        }
        .padding(.vertical, 2)
        .swipeActions {
            if !session.current { Button(endTitle) { confirms = true }.tint(Tokens.Colour.deepHeather) }
        }
    }

    private var texts: some View {
        VStack(alignment: .leading, spacing: 4) {
            AdaptiveRow(spacing: 6) {
                Text(session.label)
                    .scaledFont(16, weight: .semibold)
                    .foregroundStyle(Tokens.Colour.ink)
                    .fixedSize(horizontal: false, vertical: true)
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
        .accessibilityElement(children: .combine)
    }

    /// The end of a session of another device. This device ends its own session with `Sign out`.
    @ViewBuilder private var endButton: some View {
        if !session.current {
            Button(endTitle) { confirms = true }
                .buttonStyle(.borderless)
                .scaledFont(14, weight: .semibold)
                .tint(Tokens.Colour.deepHeather)
                .accessibilityLabel("\(endTitle), \(session.label)")
                .confirmationDialog("End the session of \(session.label)?", isPresented: $confirms, titleVisibility: .visible) {
                    Button(endTitle, role: .destructive, action: onRevoke)
                } message: {
                    if session.scope == .watch { Text("This unpairs the watch.") }
                }
        }
    }

    private var endTitle: String { "End session" }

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
struct DeleteAccountSheet: View {
    /// Exports the account data for a button on the given page. Returns `true` after a new file.
    let onExport: (UUID) async -> Bool

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var page = UUID()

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
                    Text(otherSessionsText)
                        .scaledFont(15, weight: .semibold)
                        .foregroundStyle(Tokens.Colour.ink)
                        .fixedSize(horizontal: false, vertical: true)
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
                    GlassPill(model.isExporting ? "Preparing export" : "Export data", systemImage: "square.and.arrow.down") {
                        model.errorMessage = nil
                        Task { if await onExport(page) { close() } }
                    }
                    .disabled(model.isExporting)
                }
                .padding(PhoneLayout.gutter)
            }
            .leveretScreen()
            .showsFormErrors(nil)
            .safeAreaInset(edge: .bottom) {
                Button(role: .destructive) {
                    model.errorMessage = nil
                    Task { if await model.scheduleDeletion(on: page) { close() } }
                } label: {
                    Text(model.isSchedulingDeletion ? "Scheduling" : "Delete in \(AccountDeletionStatus.graceDays) days")
                        .scaledFont(17, weight: .semibold)
                        .foregroundStyle(Tokens.Colour.canvas)
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .tint(Tokens.Colour.deepHeather)
                .disabled(model.isSchedulingDeletion)
                .padding(PhoneLayout.gutter)
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { close() } } }
        }
        .passkeyPage(page)
        .presentationDetents([.large])
    }

    /// Closes the sheet and first ends its actions, because the closing animation takes time. The end of an action does not
    /// close a sheet that the runner opened later.
    private func close() {
        guard model.passkeyCheck.isOpen(page) else { return }
        model.passkeyCheck.pageClosed(page)
        dismiss()
    }

    /// The sessions that end at the start of the deletion, and that a cancel does not bring back.
    private var otherSessionsText: String {
        model.watch == nil ? "Your other sessions end now." : "Your other sessions end now, and the watch unpairs now."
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
