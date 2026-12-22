import LeveretCore
import SwiftUI

/// One planned run: the steps with their targets, the day, a route, and the state on the watch.
///
/// The watch reads the prepared runs of the server with `GET /runs/next`, and the phone also sends them
/// over WatchConnectivity. A workout from the catalogue stays on the phone, because the API has no
/// request to store a planned run. The day and the route of a planned run are phone edits too. The
/// sheet says "On Watch" only after the watch reported the runs in its cache.
struct PlanAndSendSheet: View {
    let run: PlannedRun

    @Environment(LeveretPhoneModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var date: String = ""
    @State private var routeId: String?
    @State private var savedRouteId: String?
    @State private var isChecking = false
    @State private var showsPairing = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: PhoneLayout.gutter) {
                    VStack(alignment: .leading, spacing: 10) {
                        FamilyLine(family: run.family) {
                            Text(run.title(unit: model.units))
                                .displayFont(26)
                                .foregroundStyle(Tokens.Colour.ink)
                        }
                        WorkoutStrip(steps: run.steps, height: 30)
                        Text(WorkoutStripLayout.structureLine(run.steps, unit: model.units))
                            .scaledFont(14)
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                    .leveretCard()

                    CompareGrid {
                        CompareHeader(name: "Step", columns: ["Target", "Length"])
                        ForEach(Array(run.steps.enumerated()), id: \.offset) { _, step in
                            CompareRow(name: step.name, columns: ["Target", "Length"], values: [step.target.text(unit: model.units) ?? "-", endText(step.end)], strongColumn: 1)
                        }
                    }
                    .leveretCard()

                    VStack(alignment: .leading, spacing: 12) {
                        SectionTitle(title: "Day")
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                ForEach(model.planWeek.filter { $0.date >= model.today }) { day in
                                    Button { date = day.date } label: {
                                        Text(DayText.relative(day.date, today: model.today)).frame(minHeight: 30)
                                    }
                                        .buttonStyle(.glass)
                                        .tint(date == day.date ? Tokens.Colour.olive : Tokens.Colour.ink)
                                }
                            }
                        }
                        SectionTitle(title: "Route", trailing: "On iPhone")
                        Picker("Route", selection: $routeId) {
                            Text("No route").tag(String?.none)
                            ForEach(model.routes) { route in
                                Text("\(route.name), \(model.units.text(meters: route.distanceM))").tag(Optional(route.id))
                            }
                        }
                        .pickerStyle(.menu)
                        .tint(Tokens.Colour.deepOlive)
                    }
                    .leveretCard()

                    watchSection
                }
                .padding(PhoneLayout.gutter)
            }
            .leveretScreen()
            .navigationTitle(DayText.relative(run.date, today: model.today))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        if date != run.date { model.move(from: run.date, to: date) }
                        if routeId != savedRouteId { model.setRoute(routeId, for: run) }
                        dismiss()
                    }
                    .disabled(!hasChanges)
                }
            }
            .onAppear {
                date = run.date
                savedRouteId = model.routeId(for: run)
                routeId = savedRouteId
            }
            .sheet(isPresented: $showsPairing) { NavigationStack { WatchPairingView() } }
        }
    }

    @ViewBuilder private var watchSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(title: "Watch")
            if let watch = model.watch {
                if run.isOnServer {
                    switch watchHolds {
                    case true?:
                        Label("On Watch", systemImage: "applewatch")
                            .foregroundStyle(Tokens.Colour.olive)
                    case false?:
                        Label("Not on Watch yet", systemImage: "applewatch")
                            .foregroundStyle(Tokens.Colour.muted)
                        Text("Watch loads this run on next sync.")
                            .scaledFont(13)
                            .foregroundStyle(Tokens.Colour.muted)
                    case nil:
                        Label("Available for \(watch.deviceLabel)", systemImage: "applewatch")
                            .foregroundStyle(Tokens.Colour.olive)
                        Text("Watch loads this run on next sync.")
                            .scaledFont(13)
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                    GlassPill(isChecking ? "Checking" : "Check the server", systemImage: "arrow.triangle.2.circlepath", prominent: true) {
                        Task {
                            isChecking = true
                            await model.refresh()
                            isChecking = false
                        }
                    }
                    .disabled(isChecking)
                } else {
                    Label("Saved on iPhone only", systemImage: "iphone").foregroundStyle(Tokens.Colour.muted)
                    Text("Watch cannot load a catalogue workout yet.")
                        .scaledFont(13)
                        .foregroundStyle(Tokens.Colour.muted)
                }
            } else {
                GlassPill("Pair Watch", systemImage: "applewatch", prominent: true) { showsPairing = true }
            }
        }
        .scaledFont(15, weight: .medium)
        .leveretCard()
    }

    /// `true` when the watch reported this run in its cache, `false` when it did not, and `nil` before a report.
    private var watchHolds: Bool? {
        guard model.watchLink.status != nil else { return nil }
        return model.watchHeldRunIds.contains(run.id)
    }

    private var hasChanges: Bool {
        date != run.date || routeId != savedRouteId
    }

    private func endText(_ end: PreparedStepEnd) -> String {
        switch end {
        case let .time(seconds): RunFormat.duration(seconds: seconds)
        case let .distance(meters): model.units.stepLength(meters: meters)
        case .button: "Lap"
        }
    }
}
