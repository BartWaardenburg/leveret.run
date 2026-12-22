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

/// Decides when the phone asks the runner to accept a new critical power.
///
/// The phone never changes the critical power on its own. It asks when the fit differs from the value in use
/// by at least `thresholdWatts`. After the runner keeps the old value, the phone asks again only when
/// the fit moves at least `thresholdWatts` away from the fit that the runner declined.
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

    /// Returns the proposal, or `nil` when the change is too small or the runner declined this fit.
    public static func proposal(fittedWatts: Double?, currentWatts: Double?, keptFittedWatts: Double? = nil) -> CpProposal? {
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
