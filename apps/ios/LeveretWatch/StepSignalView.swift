import LeveretCore
import SwiftUI

/// The full-screen signal of a step change: the step that starts, its length as the largest number and its target.
/// The bottom line keeps the numbers of the step that ended.
///
/// The Paper board is A3-03, screen 2. The ground is black, so the always-on screen shows the same picture with less
/// light. A touch, the lap button and the double tap close it, and none of them ends the new step.
struct StepSignalView: View {
    let session: RunSession
    let change: RunSession.StepChange
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        LiveTextFit { rows }
            .padding(.horizontal, 6)
            .padding(.bottom, 4)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.black)
            .contentShape(Rectangle())
            .onTapGesture { session.closeStepSignal() }
            .ignoresSafeArea(edges: .bottom)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
    }

    private var rows: some View {
        VStack(spacing: 4) {
            VStack(alignment: .leading, spacing: 4) {
                MicroLabel(
                    "\(session.plan.stepTitle(change.ended.stepIndex)) done", size: 13, colour: endedColour.dimmed(isDimmed), role: .live
                )
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.trailing, 44)
                WorkoutStrip(plan: session.plan, activeIndex: change.nextIndex, progress: 0)
                    .frame(height: 7)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Spacer(minLength: 0)
            MicroLabel("Now", size: 11, colour: Tokens.Watch.label.dimmed(isDimmed), role: .live)
                .fixedSize()
            Text(session.plan.stepTitle(change.nextIndex))
                .watchFont(.text(.heavy), size: 23, role: .live)
                .foregroundStyle(Color.white.dimmed(isDimmed))
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .fixedSize(horizontal: false, vertical: true)
            length
                // The line of the digits has empty space above and under them.
                .padding(.vertical, -8)
            if let target = step.flatMap({ session.display.targetText($0.target) }) {
                Text(target)
                    .watchFont(.text(.medium), size: 14, role: .live)
                    .foregroundStyle(Tokens.Watch.label.dimmed(isDimmed))
                    .lineLimit(1)
                    .fixedSize()
            }
            Spacer(minLength: 0)
            result
        }
    }

    private var step: PreparedStep? {
        session.plan.steps.indices.contains(change.nextIndex) ? session.plan.steps[change.nextIndex] : nil
    }

    /// The length of the new step in the largest size that fits.
    private var length: some View {
        let text = lengthText
        return ViewThatFits(in: .horizontal) {
            ForEach([59.0, 50, 42, 34], id: \.self) { size in
                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    Text(text.value)
                        .watchFont(.hero, size: size)
                        .foregroundStyle(Color.white.dimmed(isDimmed))
                    if let unit = text.unit {
                        Text(unit)
                            .watchFont(.micro, size: 16, role: .live)
                            .foregroundStyle(Tokens.Watch.label.dimmed(isDimmed))
                    }
                }
                .lineLimit(1)
            }
        }
    }

    private var lengthText: (value: String, unit: String?) {
        switch step?.end {
        case let .time(seconds): return (WatchFormat.countdown(seconds), nil)
        case let .distance(meters):
            let distance = session.display.stepDistance(meters)
            return (distance.value, distance.unit)
        case .button, nil: return ("Open", nil)
        }
    }

    /// The averages of the step that ended, the value of its target first.
    private var result: some View {
        let main = change.ended.target.measure ?? .power
        let measures = [main] + [StepMeasure.power, .pace, .heartRate].filter { $0 != main }
        return VStack(spacing: 4) {
            Rectangle().fill(Tokens.Watch.hairline).frame(height: 1)
            HStack(spacing: 6) {
                ForEach(measures, id: \.self) { measure in
                    if measure != main {
                        Rectangle().fill(Tokens.Watch.hairline).frame(width: 1)
                    }
                    MetricCell(
                        label: label(measure), labelUnit: session.display.unitText(of: measure),
                        value: session.display.text(change.ended.average(of: measure), of: measure), unit: nil, size: 18,
                        colour: measure == main && change.ended.zone != .none ? endedColour : .white, role: .live
                    )
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func label(_ measure: StepMeasure) -> String {
        switch measure {
        case .power: return "Power"
        case .pace: return "Pace"
        case .heartRate: return "HR"
        }
    }

    private var endedColour: Color {
        change.ended.zone == .none ? Tokens.Watch.label : zoneColour(change.ended.zone)
    }
}
