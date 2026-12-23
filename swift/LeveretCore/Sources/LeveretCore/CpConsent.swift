import Foundation

/// A proposal to change the critical power to the value of a new fit.
public struct CpProposal: Hashable, Sendable {
    /// The fitted critical power in whole watts.
    public let fittedWatts: Int
    /// The critical power in use, in whole watts.
    public let currentWatts: Int

    public init(fittedWatts: Int, currentWatts: Int) {
        self.fittedWatts = fittedWatts
        self.currentWatts = currentWatts
    }

    /// The signed change in watts.
    public var deltaWatts: Int { fittedWatts - currentWatts }
}

/// A critical power with the power source that it belongs to.
public struct CriticalPowerInUse: Hashable, Sendable {
    public let watts: Double
    /// `nil` when the source is not known.
    public let source: RecordingPowerSource?

    public init(watts: Double, source: RecordingPowerSource?) {
        self.watts = watts
        self.source = source
    }
}

/// Decides when the phone asks the runner to accept a new critical power.
///
/// The phone never changes the critical power on its own. It asks when the fit differs from the value in use
/// by at least `thresholdWatts`. After the runner keeps the old value, the phone asks again only when
/// the fit moves at least `thresholdWatts` away from the fit that the runner declined.
///
/// The pod and the watch do not give the same watts, so a fit of one source is no news about a value of the other one.
public enum CpConsent {
    /// The smallest change in watts that gives a proposal.
    public static let thresholdWatts = 3

    /// Returns the critical power in use: the manual value in manual mode, else the last value of the server.
    ///
    /// A new fit of the phone never counts here. It becomes the value in use only after the runner accepts it,
    /// because Accept stores the fit as the manual value.
    public static func effectiveWatts(isManual: Bool, manualWatts: Double?, serverWatts: Double?) -> Double? {
        if isManual, let manualWatts, manualWatts.isFinite, manualWatts > 0 { return manualWatts }
        guard let serverWatts, serverWatts.isFinite, serverWatts > 0 else { return nil }
        return serverWatts
    }

    /// Returns the critical power in use with its source: the manual pair in manual mode, else the pair of the server.
    public static func inUse(
        isManual: Bool, manualWatts: Double?, manualSource: RecordingPowerSource?, serverWatts: Double?, serverSource: RecordingPowerSource?
    ) -> CriticalPowerInUse? {
        if let watts = effectiveWatts(isManual: isManual, manualWatts: manualWatts, serverWatts: nil) {
            return CriticalPowerInUse(watts: watts, source: manualSource)
        }
        return effectiveWatts(isManual: false, manualWatts: nil, serverWatts: serverWatts).map {
            CriticalPowerInUse(watts: $0, source: serverSource)
        }
    }

    /// Returns the proposal, or `nil` when the change is too small, the runner declined this fit, or the two values have
    /// known sources that differ.
    public static func proposal(
        fittedWatts: Double?, fittedSource: RecordingPowerSource? = nil, currentWatts: Double?, currentSource: RecordingPowerSource? = nil,
        keptFittedWatts: Double? = nil
    ) -> CpProposal? {
        if let fittedSource, let currentSource, fittedSource != currentSource { return nil }
        guard let fittedWatts, let currentWatts, fittedWatts.isFinite, currentWatts.isFinite, fittedWatts > 0, currentWatts > 0 else {
            return nil
        }
        guard max(fittedWatts, currentWatts, abs(keptFittedWatts ?? 0)) <= RunFormat.greatestValue else { return nil }
        let fitted = Int(fittedWatts.rounded())
        let current = Int(currentWatts.rounded())
        guard abs(fitted - current) >= thresholdWatts else { return nil }
        if let keptFittedWatts, keptFittedWatts.isFinite, abs(fitted - Int(keptFittedWatts.rounded())) < thresholdWatts {
            return nil
        }
        return CpProposal(fittedWatts: fitted, currentWatts: current)
    }
}
