import LeveretCore
import SwiftUI

/// One planned run: the steps with their targets, the day, a route, and the state on the watch.
///
/// The watch reads the prepared runs of the server with `GET /runs/next`. A workout from the catalogue
/// stays on the phone, because the API has no request to store a planned run. The day and the route
/// of a planned run are phone edits too. The phone cannot see when the watch loads a run, so the
/// sheet never says that the watch has the run.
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
                        HStack {
                            Text(run.name)
                                .font(Tokens.Font.display(size: 26))
                                .foregroundStyle(Tokens.Colour.ink)
                            Spacer()
                            FamilyPill(family: run.family)
                        }
                        WorkoutStrip(steps: run.steps, height: 30)
                        Text(WorkoutStripLayout.structureLine(run.steps))
                            .font(.system(size: 14))
                            .foregroundStyle(Tokens.Colour.muted)
                    }
                    .leveretCard()

                    VStack(spacing: 0) {
                        HStack(spacing: 10) {
                            ColumnLabel(text: "Step").padding(.leading, 14)
                            Spacer()
                            ColumnLabel(text: "Target")
                            ColumnLabel(text: "Length").frame(width: 64, alignment: .trailing)
                        }
                        .accessibilityHidden(true)
                        ForEach(Array(run.steps.enumerated()), id: \.offset) { index, step in
                            HStack(spacing: 10) {
                                RoundedRectangle(cornerRadius: 2).fill(step.kind.colour).frame(width: 4, height: 28)
                                Text(step.name).font(.system(size: 15)).foregroundStyle(Tokens.Colour.ink)
                                Spacer()
                                Text(step.target.text ?? "-")
                                    .font(.system(size: 14).monospacedDigit())
                                    .foregroundStyle(Tokens.Colour.muted)
                                Text(endText(step.end))
                                    .font(.system(size: 15, weight: .medium).monospacedDigit())
                                    .foregroundStyle(Tokens.Colour.ink)
                                    .frame(width: 64, alignment: .trailing)
                            }
                            .padding(.vertical, 8)
                            if index < run.steps.count - 1 { Divider().overlay(Tokens.Colour.line) }
                        }
                    }
                    .leveretCard(padding: 14)

                    VStack(alignment: .leading, spacing: 12) {
                        SectionTitle(title: "Day")
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                ForEach(model.planWeek.filter { $0.date >= model.today }) { day in
                                    Button(DayText.relative(day.date, today: model.today)) { date = day.date }
                                        .buttonStyle(.glass)
                                        .tint(date == day.date ? Tokens.Colour.olive : Tokens.Colour.ink)
                                }
                            }
                        }
                        SectionTitle(title: "Route", trailing: "On iPhone")
                        Picker("Route", selection: $routeId) {
                            Text("No route").tag(String?.none)
                            ForEach(model.routes) { route in
                                Text("\(route.name), \(RunFormat.distance(meters: route.distanceM)) km").tag(Optional(route.id))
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
                    Label("Available for \(watch.deviceLabel)", systemImage: "applewatch")
                        .foregroundStyle(Tokens.Colour.olive)
                    Text("The watch loads this run on its next sync. The watch shows the run when it has it.")
                        .font(.system(size: 13))
                        .foregroundStyle(Tokens.Colour.muted)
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
                    Text("The watch cannot load a workout from the catalogue yet.")
                        .font(.system(size: 13))
                        .foregroundStyle(Tokens.Colour.muted)
                }
            } else {
                GlassPill("Pair Watch", systemImage: "applewatch", prominent: true) { showsPairing = true }
            }
        }
        .font(.system(size: 15, weight: .medium))
        .leveretCard()
    }

    private var hasChanges: Bool {
        date != run.date || routeId != savedRouteId
    }

    private func endText(_ end: PreparedStepEnd) -> String {
        switch end {
        case let .time(seconds): RunFormat.duration(seconds: seconds)
        case let .distance(meters): meters >= 1000 ? "\(RunFormat.fixed(meters / 1000, digits: 1)) km" : "\(Int(meters)) m"
        case .button: "Lap"
        }
    }
}
