import LeveretDevice
import SwiftUI

/// The one screen of the pod spike: pod state, pod power, elapsed time and the longest power gap.
struct SpikeView: View {
    @State private var spike = SpikeSession()

    var body: some View {
        VStack(spacing: 2) {
            Text(statusText)
                .font(Tokens.Font.interface(size: 14))
                .foregroundStyle(statusColour)
                .lineLimit(statusLineLimit)
                .multilineTextAlignment(.center)
            HStack(alignment: .firstTextBaseline, spacing: 2) {
                Text(spike.podPower.map { String(Int($0.rounded())) } ?? "--")
                    .font(Tokens.Font.watchNumber(size: 64))
                    .foregroundStyle(.white)
                    .contentTransition(.identity)
                Text("W")
                    .font(Tokens.Font.interface(size: 16))
                    .foregroundStyle(.gray)
            }
            .minimumScaleFactor(0.6)
            Text(Self.clock(spike.elapsed))
                .font(Tokens.Font.watchNumber(size: 30))
                .foregroundStyle(.white)
            Text(gapText)
                .font(Tokens.Font.interface(size: 14))
                .foregroundStyle(spike.maximumGap > 3 ? Tokens.Colour.heather : .gray)
            Spacer(minLength: 4)
            actionButton
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.black)
        .onAppear { spike.prepare() }
    }

    @ViewBuilder
    private var actionButton: some View {
        switch spike.phase {
        case .ready, .ended, .failed:
            Button("Start") { Task { await spike.start() } }
                .tint(Tokens.Colour.olive)
        case .running:
            Button("End") { Task { await spike.end() } }
                .tint(.gray)
        case .starting, .ending:
            ProgressView()
        }
    }

    private var statusText: String {
        switch spike.phase {
        case let .failed(message):
            return message
        case let .ended(file):
            return "Saved \(file)"
        default:
            break
        }
        if let error = spike.recordingError {
            return "Log failed: \(error.message)"
        }
        switch spike.podState {
        case .bluetoothOff: return "Bluetooth off"
        case .unauthorized: return "Bluetooth not allowed"
        case .searching: return "Searching for pod"
        case let .connecting(name): return "Connecting \(name)"
        case let .connected(name): return name
        case let .reconnecting(name): return "Lost \(name)"
        }
    }

    /// A failure message gets more lines, so the runner can read the cause.
    private var statusLineLimit: Int {
        if case .failed = spike.phase { return 3 }
        return spike.recordingError == nil ? 1 : 3
    }

    private var statusColour: Color {
        if case .failed = spike.phase { return Tokens.Colour.heather }
        if case .ended = spike.phase { return .gray }
        if spike.recordingError != nil { return Tokens.Colour.heather }
        if case .connected = spike.podState { return .gray }
        return Tokens.Colour.heather
    }

    private var gapText: String {
        let maximum = String(format: "%.1f", spike.maximumGap)
        return spike.gapCount > 0 ? "Max gap \(maximum) s, \(spike.gapCount) over 3 s" : "Max gap \(maximum) s"
    }

    private static func clock(_ seconds: Double) -> String {
        let total = max(Int(seconds), 0)
        let hours = total / 3600
        let minutes = total % 3600 / 60
        let rest = total % 60
        return hours > 0
            ? String(format: "%d:%02d:%02d", hours, minutes, rest)
            : String(format: "%02d:%02d", minutes, rest)
    }
}

#Preview {
    SpikeView()
}
