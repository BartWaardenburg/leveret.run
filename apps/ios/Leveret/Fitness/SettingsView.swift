import LeveretCore
import SwiftUI

/// Settings, shoes, watch pairing, and the sync and data center.
struct SettingsView: View {
    @Environment(LeveretPhoneModel.self) private var model
    @State private var edit = SettingsEdit(.defaults)
    @State private var isSaving = false
    @State private var asksToSave = false
    @FocusState private var isTyping: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(\.hasUnsavedValues) private var hasUnsavedValues

    var body: some View {
        Form {
            if let warning = model.storageWarning {
                Section { StorageWarningRow(text: warning) }
            }
            Section("Units and display") {
                Picker("Distance", selection: $edit.draft.distanceUnit) {
                    Text("Kilometers").tag(DistanceUnitChoice.km)
                    Text("Miles").tag(DistanceUnitChoice.mi)
                }
                Picker("Power", selection: $edit.draft.powerDisplay) {
                    Text("Watts").tag(SettingsRecord.PowerDisplay.watts)
                    Text("% of CP").tag(SettingsRecord.PowerDisplay.percentCp)
                }
                Picker("Temperature", selection: $edit.draft.tempUnit) {
                    Text("Celsius").tag(SettingsRecord.TempUnit.c)
                    Text("Fahrenheit").tag(SettingsRecord.TempUnit.f)
                }
                VStack(alignment: .leading, spacing: 8) {
                    Text("Power smoothing")
                    Picker("Power smoothing", selection: $edit.draft.powerSmoothingSec) {
                        ForEach(SettingsRecord.powerSmoothingChoices, id: \.self) { seconds in
                            Text("\(RunFormat.whole(seconds)) s").tag(seconds)
                        }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }
                Toggle("Auto-pause on easy runs", isOn: $edit.draft.autoPauseEasy)
            }
            Section("Critical power") {
                if edit.draft.powerSourceMode != nil {
                    Picker("Power source", selection: $edit.draft.powerSourceMode) {
                        ForEach(SettingsRecord.PowerSourceMode.allCases, id: \.self) { Text($0.title).tag(Optional($0)) }
                    }
                }
                Picker("Critical power from", selection: $edit.draft.cpMode) {
                    Text("From runs").tag(SettingsRecord.CpMode.auto)
                    Text("Manual").tag(SettingsRecord.CpMode.manual)
                }
                .pickerStyle(.segmented)
                if edit.draft.cpMode == .manual {
                    HStack {
                        Text(edit.manualSource.map { "CP, \($0.title)" } ?? "CP")
                        TextField("280", text: $edit.manualCp)
                            .keyboardType(.numberPad)
                            .focused($isTyping)
                            .multilineTextAlignment(.trailing)
                        Text("W").foregroundStyle(Tokens.Colour.muted)
                    }
                }
            }
            if !edit.conflictRows.isEmpty {
                ConflictSection(rows: edit.conflictRows)
                Section { Button("Use newer values") { edit.takeNewer() } }
            }
            Section("Data") {
                NavigationLink {
                    ShoesView()
                } label: {
                    LabeledContent("Shoes", value: "\(model.activeShoes.count) active")
                }
                NavigationLink {
                    WatchPairingView()
                } label: {
                    LabeledContent("Pairing", value: model.watch?.deviceLabel ?? "Not paired")
                }
                NavigationLink {
                    SyncCenterView()
                } label: {
                    LabeledContent("Sync and data", value: model.mode == .demo ? "Demo" : "")
                }
                NavigationLink {
                    OfflineMapsView()
                } label: {
                    LabeledContent("Offline routes", value: OfflineMaps.size(model.offlineStorage.totalBytes))
                }
            }
            Section("Account") {
                NavigationLink {
                    AccountSecurityView()
                } label: {
                    Label("Account & security", systemImage: "lock.shield")
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(Tokens.Colour.canvas.ignoresSafeArea())
        .navigationTitle("Settings")
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom) { if edit.isChanged || isTyping { bottomBar } }
        .showsFormErrors()
        .revealsConflict(!edit.conflictRows.isEmpty)
        // The system button cannot ask first, so it goes away while a value is not saved.
        .navigationBarBackButtonHidden(edit.isChanged)
        // A dialog at the button is too narrow for its words at the largest text sizes.
        .alert("Save changes?", isPresented: $asksToSave) {
            Button("Save") { Task { if await save() { dismiss() } } }.disabled(!edit.canSave)
            Button("Discard changes", role: .destructive) {
                edit = SettingsEdit(model.settings)
                hasUnsavedValues.wrappedValue = false
                dismiss()
            }
            Button("Cancel", role: .cancel) {}
        }
        .toolbar {
            if edit.isChanged {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Back", systemImage: "chevron.left") {
                        isTyping = false
                        asksToSave = true
                    }
                }
            }
        }
        // The form appears again after a page such as the shoes. The changed values stay.
        .onAppear { edit.continue(from: model.settings) }
        .onChange(of: edit.isChanged) { hasUnsavedValues.wrappedValue = $1 }
        .onChange(of: model.activePowerSource, initial: true) { edit.activeSource = $1 }
        .onChange(of: model.settings) { edit.continue(from: $1) }
    }

    /// `Save`, and `Done` above the number pad, which has no key that ends the entry.
    private var bottomBar: some View {
        HStack(spacing: 10) {
            if edit.isChanged {
                FilledCapsuleButton(title: isSaving ? "Saving" : "Save") { Task { await save() } }
                    .disabled(isSaving || !edit.canSave)
                    .opacity(edit.canSave ? 1 : 0.5)
            } else {
                Spacer(minLength: 0)
            }
            if isTyping { GlassPill("Done", systemImage: "keyboard.chevron.compact.down") { isTyping = false }.labelStyle(.iconWhenRoomy).fixedSize() }
        }
        .padding(.horizontal, PhoneLayout.gutter)
        .padding(.vertical, 8)
        .background(.bar)
    }

    /// Returns `true` after the server stored the settings.
    private func save() async -> Bool {
        isTyping = false
        isSaving = true
        defer { isSaving = false }
        model.errorMessage = nil
        let sent = edit
        let outcome = await model.saveSettings(sent.settings, from: sent.base)
        // After a refusal, the newer settings of the model reach the form and show the values of both devices.
        if outcome == .changedElsewhere { edit.continue(from: model.settings) }
        return outcome == .saved
    }
}

/// The shoes with their kilometers against the limit, and the add and retire actions.
struct ShoesView: View {
    @Environment(LeveretPhoneModel.self) private var model
    @State private var adding = false

    var body: some View {
        List {
            if model.unreadableCount(.shoes) > 0 {
                UnreadableNotice(.shoe, model.unreadableCount(.shoes)).listRowBackground(Color.clear)
            }
            if !model.activeShoes.isEmpty { Section {
                ForEach(model.activeShoes) { shoe in
                    ShoeRow(shoe: shoe)
                        .swipeActions {
                            Button("Retire") {
                                Task { await model.updateShoe(id: shoe.id, patch: ShoePatch(retiredAt: Int64(Date().timeIntervalSince1970 * 1000))) }
                            }
                            .tint(Color(hex: DesignTokens.Palette.deepOlive))
                        }
                }
            } header: {
                ShoeColumnsHeader(title: "Active")
            } }
            let retired = model.shoes.filter(\.isRetired)
            if !retired.isEmpty {
                Section {
                    ForEach(retired) { ShoeRow(shoe: $0) }
                } header: {
                    ShoeColumnsHeader(title: "Retired")
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(Tokens.Colour.canvas.ignoresSafeArea())
        .overlay {
            if model.shoes.isEmpty, model.unreadableCount(.shoes) == 0 {
                ContentUnavailableView {
                    Label("No shoes", systemImage: "shoe")
                } actions: {
                    Button("Add shoe") { adding = true }
                }
            }
        }
        .navigationTitle("Shoes")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { adding = true } label: { Image(systemName: "plus") }
                    .accessibilityLabel("Add a shoe")
            }
        }
        .sheet(isPresented: $adding) { AddShoeSheet() }
    }
}

/// The widths of the kilometer columns of the shoe list.
private enum ShoeColumns {
    static let km: CGFloat = 44
    static let limit: CGFloat = 44
}

/// The widths of the kilometer columns, scaled with the text size so a 4-digit value fits at each size.
private struct ShoeColumnWidths: DynamicProperty {
    @ScaledMetric(relativeTo: .subheadline) var km = ShoeColumns.km
    @ScaledMetric(relativeTo: .subheadline) var limit = ShoeColumns.limit
}

/// The title of a shoe section with the headers of the kilometer columns.
private struct ShoeColumnsHeader: View {
    let title: String

    @Environment(LeveretPhoneModel.self) private var model
    private var widths = ShoeColumnWidths()
    @Environment(\.dynamicTypeSize) private var typeSize

    init(title: String) {
        self.title = title
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(title)
            Spacer()
            if !typeSize.isAccessibilitySize {
                Group {
                    ColumnLabel(text: model.units.columnName).frame(width: widths.km, alignment: .trailing)
                    ColumnLabel(text: "Limit").frame(width: widths.limit, alignment: .trailing)
                }
                .accessibilityHidden(true)
            }
        }
        .textCase(nil)
    }
}

private struct ShoeRow: View {
    let shoe: ShoeRecord

    @Environment(LeveretPhoneModel.self) private var model
    private var widths = ShoeColumnWidths()
    @Environment(\.dynamicTypeSize) private var typeSize

    init(shoe: ShoeRecord) {
        self.shoe = shoe
    }

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                stacked
            } else {
                columns
            }
        }
        .padding(.vertical, 4)
        .opacity(shoe.isRetired ? 0.6 : 1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
    }

    /// The name and the kilometers on one line, with the kilometers in the columns of the header.
    private var columns: some View {
        HStack(spacing: 12) {
            ShoeSilhouette(shoe: shoe).frame(width: 64, height: 28)
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    name
                        .layoutPriority(1)
                    Spacer(minLength: 0)
                    Text(model.units.number(km: shoe.totalKm, digits: 0))
                        .foregroundStyle(Tokens.Colour.ink)
                        .frame(width: widths.km, alignment: .trailing)
                    Text(limitText)
                        .foregroundStyle(Tokens.Colour.muted)
                        .frame(width: widths.limit, alignment: .trailing)
                }
                .scaledFont(14)
                wearBar
            }
        }
    }

    /// At the accessibility sizes: the full name, then one line for the kilometers and one line for the limit.
    private var stacked: some View {
        VStack(alignment: .leading, spacing: 6) {
            name
            Group {
                LabelledValue(label: model.units.columnName) { Text(model.units.number(km: shoe.totalKm, digits: 0)).foregroundStyle(Tokens.Colour.ink) }
                LabelledValue(label: "Limit") { Text(limitText).foregroundStyle(Tokens.Colour.muted) }
            }
            .scaledFont(14)
            wearBar
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var name: some View {
        Text(shoe.name)
            .scaledFont(16, weight: .semibold)
            .foregroundStyle(Tokens.Colour.ink)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var limitText: String {
        shoe.limitKm.map { model.units.number(km: $0, digits: 0) } ?? "-"
    }

    @ViewBuilder private var wearBar: some View {
        if let wear = shoe.wear {
            HairlineBar(fraction: wear, colour: wear >= 0.9 ? Tokens.Colour.deepHeather : Tokens.Colour.olive)
        }
    }

    private var spoken: String {
        let limit = shoe.limitKm.map { "limit \(model.units.number(km: $0, digits: 0)) \(model.units.spokenName)" } ?? "no limit"
        return "\(shoe.name), \(model.units.number(km: shoe.totalKm, digits: 0)) \(model.units.spokenName), \(limit)"
    }
}

/// Adds a shoe with `POST /shoes`.
private struct AddShoeSheet: View {
    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var brand = ""
    @State private var modelName = ""
    /// The limit in the unit of the runner.
    @State private var limit = ""

    var body: some View {
        NavigationStack {
            Form {
                TextField("Brand", text: $brand)
                TextField("Model", text: $modelName)
                HStack {
                    TextField("Limit", text: $limit).keyboardType(.numberPad)
                    Text(model.units.symbol).foregroundStyle(Tokens.Colour.muted)
                }
            }
            .showsFormErrors()
            .navigationTitle("Add shoe")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") {
                        model.errorMessage = nil
                        Task {
                            if await model.addShoe(brand: brand, model: modelName, limitKm: entry.km) { dismiss() }
                        }
                    }
                    .disabled(brand.trimmingCharacters(in: .whitespaces).isEmpty || modelName.trimmingCharacters(in: .whitespaces).isEmpty || entry == .invalid)
                }
            }
        }
        .presentationDetents([.medium])
        .interactiveDismissDisabled(!brand.isEmpty || !modelName.isEmpty || limit != ShoeLimitEntry.defaultText(unit: model.units))
        .onAppear { limit = ShoeLimitEntry.defaultText(unit: model.units) }
    }

    private var entry: ShoeLimitEntry { ShoeLimitEntry(text: limit, unit: model.units) }
}

/// Pairs the watch of this iPhone over WatchConnectivity, or a watch that shows a code.
///
/// "Pair Watch" sends a session to the Leveret Watch app of this iPhone. For the code, the runner enters
/// the code that the watch shows, and the phone claims it.
struct WatchPairingView: View {
    @Environment(LeveretPhoneModel.self) private var model
    @State private var code = ""
    @State private var message: String?
    @State private var isClaiming = false
    @State private var handoffMessage: String?
    @FocusState private var focused: Bool

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                if let watch = model.watch {
                    VStack(spacing: 8) {
                        Image(systemName: "applewatch.radiowaves.left.and.right").scaledFont(40).foregroundStyle(Tokens.Colour.olive)
                        Text(watch.deviceLabel).displayFont(24).foregroundStyle(Tokens.Colour.ink)
                        Text(watch.expiresAt.map { "Paired until \(DayText.dayMonthYear(Date(timeIntervalSince1970: Double($0) / 1000)))" } ?? "Paired")
                            .scaledFont(15)
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .leveretCard()
                }
                if model.mode == .live {
                    phoneHandoff
                }
                VStack(spacing: 16) {
                    Text("Pairing code").scaledFont(17, weight: .semibold).foregroundStyle(Tokens.Colour.ink)
                    ZStack {
                        TextField("", text: $code)
                            .keyboardType(.asciiCapable)
                            .textInputAutocapitalization(.characters)
                            .autocorrectionDisabled()
                            .focused($focused)
                            .opacity(0.02)
                            .onChange(of: code) { _, value in code = WatchCode.typed(value) }
                            .accessibilityLabel("Pairing code")
                            .accessibilityValue((code.map(String.init) + ["\(code.count) of \(WatchCode.length) characters"]).joined(separator: " "))
                        HStack(spacing: 8) {
                            ForEach(0..<WatchCode.length, id: \.self) { index in
                                let characters = Array(code)
                                Text(index < characters.count ? String(characters[index]) : " ")
                                    .scaledFont(28, weight: .semibold)
                                    .frame(width: 44, height: 56)
                                    .background(RoundedRectangle(cornerRadius: 10).fill(Tokens.Colour.surface))
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 10)
                                            .strokeBorder(index == characters.count && focused ? Tokens.Colour.olive : Tokens.Colour.muted.opacity(0.6), lineWidth: index == characters.count && focused ? 2 : 1)
                                    )
                            }
                        }
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                    }
                    .contentShape(Rectangle())
                    .onTapGesture { focused = true }
                    PasteButton(payloadType: String.self) { texts in
                        let pasted = texts.first ?? ""
                        Task { @MainActor in code = WatchCode.typed(pasted) }
                    }
                    .buttonBorderShape(.capsule)
                    .tint(Tokens.Colour.deepOlive)
                    // The system draws the text of this button in white, so its ground keeps the dark tone.
                    .environment(\.colorScheme, .light)
                    if let message {
                        Text(message).scaledFont(14).foregroundStyle(Tokens.Colour.deepHeather)
                    }
                    GlassPill(isClaiming ? "Pairing" : "Pair Watch", systemImage: "link", prominent: true) {
                        Task {
                            isClaiming = true
                            message = await model.claimWatch(code: code)
                            if message == nil {
                                code = ""
                                focused = false
                            }
                            isClaiming = false
                        }
                    }
                    .disabled(!WatchCode.isComplete(code) || isClaiming)
                }
                .leveretCard()
            }
            .padding(PhoneLayout.gutter)
        }
        .leveretScreen()
        .navigationTitle("Watch")
        .onAppear { focused = model.watch == nil && !model.canPairWatchFromPhone }
    }

    /// The pairing of the watch of this iPhone, without a code.
    private var phoneHandoff: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Watch of this iPhone").scaledFont(17, weight: .semibold).foregroundStyle(Tokens.Colour.ink)
            if let handoffText {
                Text(handoffText)
                    .scaledFont(15)
                    .foregroundStyle(Tokens.Colour.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let text = handoffMessage ?? model.watchLink.message {
                Text(text)
                    .scaledFont(14)
                    .foregroundStyle(Tokens.Colour.deepHeather)
                    .fixedSize(horizontal: false, vertical: true)
            }
            GlassPill(isHandingOff ? "Pairing" : "Pair Watch", systemImage: "applewatch", prominent: true) {
                Task {
                    handoffMessage = nil
                    handoffMessage = await model.bridges?.pairWatchFromPhone()
                }
            }
            .disabled(!model.canPairWatchFromPhone || isHandingOff)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .leveretCard()
    }

    private var isHandingOff: Bool {
        model.watchLink.isPairing || model.watchLink.pendingHandoff != nil
    }

    /// What the runner has to do first, or `nil` when the button can pair now.
    private var handoffText: String? {
        let link = model.watchLink.link
        if model.watchLink.pendingHandoff != nil { return "Open Leveret on the watch" }
        if !link.isActivated { return "Pair an Apple Watch with this iPhone first" }
        if !link.hasCounterpart { return "Install Leveret on the watch" }
        return nil
    }
}

/// The account connection, Apple Health, the sync log and the exports.
struct SyncCenterView: View {
    @Environment(LeveretPhoneModel.self) private var model

    var body: some View {
        Form {
            if let warning = model.storageWarning {
                Section {
                    StorageWarningRow(text: warning)
                    ForEach(model.storageFailures.sorted { $0.key < $1.key }, id: \.key) { key, reason in
                        LabeledContent(key, value: reason).scaledFont(13)
                    }
                }
            }
            Section("Account") {
                if model.mode == .live {
                    LabeledContent("Server", value: PhoneCredentials.device.serverURL?.host() ?? "-")
                    LabeledContent("Sign-in", value: model.session?.method == .passkey ? "Passkey" : "Sign-in code")
                    Button("Sync now") { Task { await model.refresh() } }
                        .disabled(model.isSyncing)
                    Button("Sign out", role: .destructive) { model.signOut() }
                } else {
                    Button("Sign in") { model.leaveDemo() }
                }
            }
            Section("Apple Health") {
                NavigationLink {
                    HealthAccessView()
                } label: {
                    LabeledContent("Status", value: HealthStatusText.status(model.health.access))
                }
                LabeledContent("Workouts", value: healthWorkoutsText)
            }
            Section("Export") {
                if let csv = runsCSV() {
                    ShareLink(item: csv) { Label("Runs as CSV", systemImage: "tablecells") }
                }
            }
            Section("Sync log") {
                if model.syncLog.isEmpty {
                    Text("No entries").foregroundStyle(Tokens.Colour.muted)
                }
                ForEach(model.syncLog) { event in
                    HStack(alignment: .firstTextBaseline) {
                        Image(systemName: icon(event.kind)).foregroundStyle(colour(event.kind)).frame(width: 20)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(event.text).scaledFont(15)
                            FactLine(label(event.kind), DayText.moment(event.at))
                                .scaledFont(12)
                                .foregroundStyle(Tokens.Colour.muted)
                        }
                    }
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(Tokens.Colour.canvas.ignoresSafeArea())
        .navigationTitle("Sync and data")
    }

    /// The number of Apple Health runs that Leveret does not have, or the default source of the runs.
    private var healthWorkoutsText: String {
        guard model.mode == .live, model.health.access == .connected, let ledger = model.health.ledger else {
            return "Watch uploads"
        }
        let count = HealthImportPlan.classify(ledger.runs.map(\.run), known: model.knownRuns)
            .filter { $0.runClass == .new }
            .count
        return "\(count) not in Leveret"
    }

    private func runsCSV() -> URL? {
        var lines = ["date,title,family,distance_m,duration_s,avg_power_w,avg_heart_rate_bpm"]
        for run in model.runs {
            let title = run.displayTitle.replacingOccurrences(of: "\"", with: "\"\"")
            lines.append([
                run.day, "\"\(title)\"", run.family?.rawValue ?? "", RunFormat.whole(run.distanceM), "\(run.durationSec)",
                run.averagePowerW.map(RunFormat.whole) ?? "", run.averageHeartRateBpm.map(RunFormat.whole) ?? "",
            ].joined(separator: ","))
        }
        return try? model.exports.write(Data((lines.joined(separator: "\n") + "\n").utf8), name: "leveret-runs.csv")
    }

    private func icon(_ kind: SyncEvent.Kind) -> String {
        switch kind {
        case .refreshed: "arrow.triangle.2.circlepath"
        case .imported: "square.and.arrow.down"
        case .duplicate: "doc.on.doc"
        case .failed: "exclamationmark.triangle"
        case .edited: "pencil"
        case .deleted: "trash"
        }
    }

    private func label(_ kind: SyncEvent.Kind) -> String {
        switch kind {
        case .refreshed: "Synced"
        case .imported: "Imported"
        case .duplicate: "Duplicate skipped"
        case .failed: "Failed"
        case .edited: "Saved"
        case .deleted: "Deleted"
        }
    }

    private func colour(_ kind: SyncEvent.Kind) -> Color {
        switch kind {
        case .failed: Tokens.Colour.deepHeather
        case .duplicate: Tokens.Colour.ochre
        default: Tokens.Colour.olive
        }
    }
}

/// The warning when this iPhone failed to store or remove data.
struct StorageWarningRow: View {
    let text: String

    var body: some View {
        Label(text, systemImage: "externaldrive.badge.exclamationmark")
            .scaledFont(15)
            .foregroundStyle(Tokens.Colour.deepHeather)
    }
}
