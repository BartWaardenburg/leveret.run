import LeveretCore

/// How a screen shows the powers of one run or one workout: in watts, or in percent of a critical power.
///
/// The critical power itself, the efficiency, the power curve and the attempts of a stretch stay in watts.
enum PowerScale: Hashable, Sendable {
    case watts
    /// The value is the critical power of the run or of the workout, above 0.
    case percent(ofCp: Double)

    /// The scale of the settings. Without a critical power it is watts.
    init(_ display: SettingsRecord.PowerDisplay, cpWatts: Double?) {
        if display == .percentCp, let cpWatts, cpWatts > 0 { self = .percent(ofCp: cpWatts) } else { self = .watts }
    }

    /// The unit in the head of a column, `W` or `% CP`.
    var unit: String {
        switch self {
        case .watts: "W"
        case .percent: "% CP"
        }
    }

    /// The unit for VoiceOver.
    var spokenUnit: String {
        switch self {
        case .watts: "watts"
        case .percent: "percent of critical power"
        }
    }

    func value(_ watts: Double) -> Double {
        switch self {
        case .watts: watts
        case let .percent(cp): watts / cp * 100
        }
    }

    /// The power as a whole number without its unit.
    func number(_ watts: Double) -> String { RunFormat.whole(value(watts)) }

    /// The two limits of a target without the unit, for example `285-300`.
    func range(_ low: Double, _ high: Double) -> String { "\(number(low))-\(number(high))" }

    /// A number or a range with its unit, for example `285 W` or `98-102% CP`.
    func text(_ number: String) -> String {
        switch self {
        case .watts: "\(number) W"
        case .percent: "\(number)% CP"
        }
    }
}

extension LeveretPhoneModel {
    /// The scale of a done run: the critical power of its day on the scale of its power source.
    func powerScale(of run: RunRecord) -> PowerScale { PowerScale(settings.powerDisplay, cpWatts: run.cpWatts) }

    /// The scale of the planned runs and the workouts: the critical power in use.
    var planPowerScale: PowerScale { PowerScale(settings.powerDisplay, cpWatts: currentCp?.watts) }
}
