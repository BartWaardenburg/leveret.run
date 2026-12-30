import LeveretCore
import SwiftUI

/// The layout values of the phone screens.
enum PhoneLayout {
    static let gutter: CGFloat = 16
    static let cardRadius: CGFloat = 14
    static let cardPadding: CGFloat = 16
    static let familyPillWidth: CGFloat = 92
    static let statusDot: CGFloat = 8
    /// The smallest side of the area that takes a touch.
    static let touchTarget: CGFloat = 44
}

/// A small capsule that takes touches in an area of at least 44 by 44 points.
struct CompactCapsuleStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaledFont(13, weight: .semibold)
            .lineLimit(1)
            .fixedSize()
            .foregroundStyle(Tokens.Colour.deepOlive)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(Capsule().fill(Tokens.Colour.deepOlive.opacity(0.12)))
            .opacity(isEnabled ? (configuration.isPressed ? 0.6 : 1) : 0.4)
            .frame(minWidth: PhoneLayout.touchTarget, minHeight: PhoneLayout.touchTarget)
            .contentShape(Rectangle())
    }
}

extension View {
    /// A raised card on the canvas: a 14 pt radius, a 1 pt edge and a soft layered shadow.
    /// In dark mode the card is matte: the shadow token is clear and only the edge shows.
    func leveretCard(padding: CGFloat = PhoneLayout.cardPadding) -> some View {
        self
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: PhoneLayout.cardRadius, style: .continuous)
                    .fill(Tokens.Colour.surface)
                    .shadow(color: Tokens.Colour.cardShadow.opacity(0.04), radius: 1, y: 1)
                    .shadow(color: Tokens.Colour.cardShadow.opacity(0.06), radius: 12, y: 6)
            )
            .overlay(
                RoundedRectangle(cornerRadius: PhoneLayout.cardRadius, style: .continuous)
                    .strokeBorder(Tokens.Colour.cardEdge, lineWidth: 1)
            )
    }

    /// The warm canvas ground behind a screen.
    func leveretScreen() -> some View {
        self
            .scrollContentBackground(.hidden)
            .background(Tokens.Colour.canvas.ignoresSafeArea())
    }
}

/// A capsule action on Liquid Glass.
struct GlassPill: View {
    let title: String
    let systemImage: String?
    var prominent = false
    let action: () -> Void

    init(_ title: String, systemImage: String? = nil, prominent: Bool = false, action: @escaping () -> Void) {
        self.title = title
        self.systemImage = systemImage
        self.prominent = prominent
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Group {
                if let systemImage {
                    Label(title, systemImage: systemImage)
                } else {
                    Text(title)
                }
            }
            .scaledFont(15, weight: .semibold)
            .padding(.horizontal, 4)
            .frame(minHeight: 30)
        }
        .buttonStyle(.glass)
        .tint(prominent ? Tokens.Colour.olive : Tokens.Colour.ink)
    }
}

/// The title of a section, in sentence case, with an optional trailing value.
///
/// The trailing value moves under the title when both do not fit on one line.
struct SectionTitle: View {
    let title: String
    var trailing: String?

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline) {
                titleText
                Spacer()
                trailingText
            }
            VStack(alignment: .leading, spacing: 2) {
                titleText
                trailingText
            }
        }
    }

    private var titleText: some View {
        Text(title)
            .scaledFont(17, weight: .semibold)
            .foregroundStyle(Tokens.Colour.ink)
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var trailingText: some View {
        if let trailing {
            Text(trailing)
                .scaledFont(14)
                .foregroundStyle(Tokens.Colour.muted)
        }
    }
}

/// Views side by side, such as readouts.
///
/// The views stack at the accessibility text sizes and when one line is too narrow for them, so no number clips.
struct AdaptiveRow<Content: View>: View {
    var spacing: CGFloat = 24
    @ViewBuilder let content: Content

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if typeSize.isAccessibilitySize {
            stacked
        } else {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: spacing) { content }
                stacked
            }
        }
    }

    private var stacked: some View {
        VStack(alignment: .leading, spacing: 12) { content }
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A number with its unit and a plain label under it.
struct Readout: View {
    let value: String
    var unit: String?
    let label: String
    var alignment: HorizontalAlignment = .leading
    var size: CGFloat = 22

    var body: some View {
        VStack(alignment: alignment, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(value)
                    .scaledFont(size, weight: .semibold)
                    .foregroundStyle(Tokens.Colour.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
                if let unit {
                    Text(unit)
                        .scaledFont(13, weight: .medium)
                        .foregroundStyle(Tokens.Colour.muted)
                }
            }
            Text(label)
                .scaledFont(13)
                .foregroundStyle(Tokens.Colour.muted)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Rows of readouts in aligned columns. At the accessibility sizes each readout has its own line.
struct ReadoutGrid: View {
    let rows: [[Readout]]

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(Array(rows.joined().enumerated()), id: \.offset) { $0.element }
            }
        } else {
            Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 14) {
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    GridRow {
                        ForEach(Array(row.enumerated()), id: \.offset) { $0.element.frame(maxWidth: .infinity, alignment: .leading) }
                    }
                }
            }
        }
    }
}

/// The badge of a run family in its full colour, at a fixed width so a column of badges lines up.
///
/// The width scales with the text size, so the longest family name, `Steady hard`, fits at each size.
///
/// A run without a family has no badge.
struct FamilyPill: View {
    let family: RecordingFamily?

    @ScaledMetric(relativeTo: .caption) private var width = PhoneLayout.familyPillWidth

    var body: some View {
        if let family {
            Text(family.title)
                .scaledFont(12, weight: .semibold)
                .lineLimit(1)
                .foregroundStyle(family.textColour)
                .padding(.vertical, 4)
                .frame(width: width)
                .background(Capsule().fill(family.colour))
        }
    }
}

/// The small uppercase tag of a run family in a list row. The tag is as wide as its name.
struct FamilyTag: View {
    let family: RecordingFamily

    var body: some View { RowTag(title: family.title, fill: family.colour, text: family.textColour) }
}

/// The ink tag of a race in a list row, beside the tag of its family.
struct RaceTag: View {
    var body: some View { RowTag(title: "Race", fill: Tokens.Family.test, text: Tokens.Family.text) }
}

/// The tags of a run in a list row. They stack when one line is too narrow for both.
struct RunTags: View {
    let family: RecordingFamily?
    let isRace: Bool

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 5) { tags }
            VStack(alignment: .leading, spacing: 5) { tags }
        }
    }

    @ViewBuilder private var tags: some View {
        if isRace { RaceTag() }
        if let family { FamilyTag(family: family) }
    }
}

private struct RowTag: View {
    let title: String
    let fill: Color
    let text: Color

    var body: some View {
        Text(title)
            .scaledFont(9.5, weight: .semibold)
            .tracking(0.76)
            .textCase(.uppercase)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .foregroundStyle(text)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .frame(minHeight: 18)
            .background(RoundedRectangle(cornerRadius: 4, style: .continuous).fill(fill))
    }
}

/// The result of a run in a list row: the critical power of a test, or a personal best.
///
/// The label moves under the power when one line is too narrow for both.
struct ResultPill: View {
    let result: RunResult
    /// The scale of a personal best. A critical power stays in watts.
    let scale: PowerScale

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 5) { texts }
                .modifier(PillGround(shape: Capsule(), fill: fill))
            VStack(alignment: .leading, spacing: 0) { texts }
                .modifier(PillGround(shape: RoundedRectangle(cornerRadius: 11, style: .continuous), fill: fill))
        }
        .lineLimit(1)
        .minimumScaleFactor(0.6)
        .foregroundStyle(text)
    }

    @ViewBuilder private var texts: some View {
        Text(value).scaledFont(12, weight: .bold)
        Text(result.label).scaledFont(11, weight: .medium).tracking(0.22)
    }

    private struct PillGround<Ground: Shape>: ViewModifier {
        let shape: Ground
        let fill: Color

        func body(content: Content) -> some View {
            content
                .padding(.horizontal, 9)
                .padding(.vertical, 3)
                .frame(minHeight: 22)
                .background(shape.fill(fill))
        }
    }

    private var value: String {
        switch result {
        case let .criticalPower(watts): PowerScale.watts.text(RunFormat.whole(watts))
        case let .personalBest(watts, _): scale.text(scale.number(watts))
        }
    }

    private var fill: Color {
        switch result {
        case .criticalPower: Tokens.Pill.cpFill
        case .personalBest: Tokens.Pill.bestFill
        }
    }

    private var text: Color {
        switch result {
        case .criticalPower: Tokens.Pill.cpText
        case .personalBest: Tokens.Pill.bestText
        }
    }
}

extension RunResult {
    /// The result for VoiceOver, for example `critical power 305 watts` or `5 min personal record 312 watts`.
    func spoken(scale: PowerScale) -> String {
        switch self {
        case let .criticalPower(watts): "critical power \(RunFormat.whole(watts)) \(PowerScale.watts.spokenUnit)"
        case let .personalBest(watts, duration): "\(duration) personal record \(scale.number(watts)) \(scale.spokenUnit)"
        }
    }
}

/// The level of a load as 4 pips: olive for 1 and 2, ochre for 3, deep heather for 4.
struct LoadMeter: View {
    let level: LoadLevel

    var body: some View {
        HStack(spacing: 3) {
            ForEach(LoadLevel.allCases, id: \.self) { pip in
                Circle()
                    .fill(pip.rawValue <= level.rawValue ? colour : Tokens.Colour.pipOff)
                    .frame(width: 6, height: 6)
            }
        }
        .accessibilityHidden(true)
    }

    private var colour: Color {
        switch level {
        case .one, .two: Tokens.Colour.olive
        case .three: Tokens.Colour.ochre
        case .four: Tokens.Colour.deepHeather
        }
    }
}

/// The ink badge of a race, beside the badge of its family.
struct RaceBadge: View {
    var body: some View {
        Text("Race")
            .scaledFont(12, weight: .semibold)
            .lineLimit(1)
            .fixedSize()
            .foregroundStyle(Tokens.Colour.canvas)
            .padding(.vertical, 4)
            .padding(.horizontal, 10)
            .background(Capsule().fill(Tokens.Colour.ink))
    }
}

/// A title or a date with the family badge at the end of the line.
///
/// The badge moves under the text when both do not fit on one line, so the text never breaks inside a word.
struct FamilyLine<Leading: View>: View {
    let family: RecordingFamily?
    var isRace = false
    @ViewBuilder let leading: Leading

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                leading.lineLimit(1)
                Spacer(minLength: 8)
                badges
            }
            VStack(alignment: .leading, spacing: 6) {
                leading.fixedSize(horizontal: false, vertical: true)
                if family != nil || isRace { badges }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var badges: some View {
        HStack(spacing: 6) {
            if isRace { RaceBadge() }
            FamilyPill(family: family)
        }
    }
}

/// One 8 pt dot or ring for the state of a plan day.
struct StatusDot: View {
    let status: PlanDayStatus

    var body: some View {
        ZStack {
            switch status {
            case .done:
                Circle().fill(Tokens.Colour.olive)
            case .today:
                Circle().strokeBorder(Tokens.Colour.olive, lineWidth: 2)
            case .planned:
                Circle().strokeBorder(Tokens.Colour.muted.opacity(0.6), lineWidth: 1.5)
            case .missed:
                Circle().strokeBorder(Tokens.Colour.ochre, lineWidth: 1.5)
            case .skipped:
                Circle().fill(Tokens.Colour.line)
            case .rest:
                Circle().fill(Tokens.Colour.line.opacity(0.6)).frame(width: 4, height: 4)
            }
        }
        .frame(width: PhoneLayout.statusDot, height: PhoneLayout.statusDot)
        .accessibilityLabel(status.title ?? "Rest")
    }
}

extension PlanDayStatus {
    /// The state of a plan day in a word, or `nil` for a rest day.
    var title: String? {
        switch self {
        case .done: "Done"
        case .today: "Today"
        case .planned: "Planned"
        case .missed: "Missed"
        case .skipped: "Skipped"
        case .rest: nil
        }
    }
}

/// A thin horizontal bar with a filled share.
struct HairlineBar: View {
    let fraction: Double
    var colour: Color = Tokens.Colour.olive
    var height: CGFloat = 4

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(Tokens.Colour.line.opacity(0.6))
                Capsule().fill(colour).frame(width: proxy.size.width * min(1, max(0, fraction)))
            }
        }
        .frame(height: height)
    }
}

extension RecordingFamily {
    var colour: Color {
        switch self {
        case .easy: Tokens.Family.easy
        case .reps: Tokens.Family.reps
        case .long: Tokens.Family.long
        case .steadyHard: Tokens.Family.steadyHard
        case .test: Tokens.Family.test
        }
    }

    /// The text colour on `colour`.
    var textColour: Color { Tokens.Family.text }
}

extension PreparedStepTarget {
    /// The target as text, for example `330-350 W`, `98-102% CP` or `4:05-4:15 /km`, or `nil` without a target.
    func text(unit: DistanceUnitChoice, power: PowerScale) -> String? {
        switch self {
        case let .power(low, high): power.text(power.range(low, high))
        case let .pace(low, high): "\(RunFormat.pace(secondsPerKm: low, unit: unit))-\(unit.paceText(secondsPerKm: high))"
        case let .heartRate(low, high): "\(RunFormat.whole(low))-\(RunFormat.whole(high)) bpm"
        case .none: nil
        }
    }
}

/// Short date texts for the phone.
enum DayText {
    /// `Today`, `Tomorrow`, `Yesterday`, or the weekday and the day, for example `Sat 20 Dec`.
    static func relative(_ date: String, today: String) -> String {
        guard let day = IsoDay.epochDay(date), let now = IsoDay.epochDay(today) else { return date }
        switch day - now {
        case 0: return "Today"
        case 1: return "Tomorrow"
        case -1: return "Yesterday"
        default: return short(date)
        }
    }

    /// The weekday, the day and the month, for example `Sat 20 Dec`.
    static func short(_ date: String) -> String {
        guard let day = IsoDay.epochDay(date) else { return date }
        let parts = date.split(separator: "-")
        let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        let month = Int(parts[1]).map { months[max(0, min(11, $0 - 1))] } ?? ""
        return "\(weekday(day)) \(Int(parts[2]) ?? 0) \(month)"
    }

    /// The day and the month, for example `20 Dec`.
    static func dayMonth(_ date: String) -> String {
        short(date).split(separator: " ").dropFirst().joined(separator: " ")
    }

    /// The time of day in 24 hours, for example `06:42`, in the time zone of the phone.
    static func clock(_ date: Date) -> String {
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        let hour = parts.hour ?? 0
        let minute = parts.minute ?? 0
        return "\(hour < 10 ? "0" : "")\(hour):\(minute < 10 ? "0" : "")\(minute)"
    }

    /// A date with the year, for example `15 Feb 2027`, in the time zone of the phone.
    static func dayMonthYear(_ date: Date) -> String {
        let parts = Calendar.current.dateComponents([.year, .month, .day], from: date)
        let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        return "\(parts.day ?? 1) \(months[max(0, min(11, (parts.month ?? 1) - 1))]) \(parts.year ?? 1970)"
    }

    /// A moment with the date and the time, for example `17 Dec 2026 at 07:50`.
    static func moment(_ date: Date) -> String {
        "\(dayMonthYear(date)) at \(clock(date))"
    }

    /// The start of a run, for example `Tue 15 Dec at 06:42`. The day and the time are both in the time zone of the run.
    static func start(_ run: RunRecord) -> String {
        LocalMoment.start(epochMs: run.startedAt, timeZone: run.timeZone.flatMap(TimeZone.init(identifier:)) ?? .current)
    }

    /// The short weekday of a day number, for example `Mon`.
    static func weekday(_ epochDay: Int) -> String {
        ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][IsoDay.mondayIndex(epochDay: epochDay)]
    }
}

extension AxisLabels.Anchor {
    /// The point of the label that stands at its tick on a horizontal axis.
    var unitPoint: UnitPoint {
        switch self {
        case .leading: .topLeading
        case .trailing: .topTrailing
        }
    }
}

/// The width of text in the default font, for a layout that depends on whether texts fit.
enum TextWidth {
    /// Returns the width in points of `text` at `size` points, with digits of one width.
    static func of(_ text: String, size: CGFloat, weight: UIFont.Weight = .regular) -> CGFloat {
        (text as NSString).size(withAttributes: [.font: UIFont.monospacedDigitSystemFont(ofSize: size, weight: weight)]).width
    }
}

/// A label that leaves its icon out at the accessibility sizes, so a long word stays whole on its line.
struct IconWhenRoomyLabelStyle: LabelStyle {
    @Environment(\.dynamicTypeSize) private var typeSize

    func makeBody(configuration: Configuration) -> some View {
        if typeSize.isAccessibilitySize {
            configuration.title
        } else {
            Label { configuration.title } icon: { configuration.icon }
        }
    }
}

extension LabelStyle where Self == IconWhenRoomyLabelStyle {
    static var iconWhenRoomy: IconWhenRoomyLabelStyle { IconWhenRoomyLabelStyle() }
}
