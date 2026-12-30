import Foundation
import LeveretCore

/// Synthetic sample data for the demo mode, so every screen has content without a server.
///
/// The data is deterministic for a given day: 12 weeks of runs on a weekly pattern, the next 7 days of plan,
/// shoes, routes, stretches, a fitness series, best efforts and recovery values. No real run is in it.
enum DemoSeed {
    struct Seed {
        var runs: [RunRecord]
        var runPlans: [String: [PreparedStep]]
        /// The scheduled runs of this week and of the next 7 days.
        var scheduled: [ScheduledRun]
        var library: WorkoutLibrary
        var fitness: FitnessReport
        /// The effort of each run at each standard distance.
        var efforts: [Int: [EffortRecord]]
        var records: RecordsReport
        var shoes: [ShoeRecord]
        var routes: [RouteRecord]
        var stretches: [StretchRecord]
        var watch: WatchLink
        var recovery: [RecoveryDay]
        var plan: TrainingPlan
        var cpWatts: Double
        /// The critical power after each run, oldest first.
        var cpPoints: [(date: String, runId: String, cp: Double)]
    }

    /// The meters per second for one watt, for a runner of about 70 kg.
    static let metersPerSecondPerWatt = 1 / 72.8
    private static let wPrime = 18_000.0
    private static let weeks = 12
    private static let effortDurations = [5, 15, 30, 60, 120, 180, 300, 600, 720, 1200, 1800, 3600]

    static func make(today: String) -> Seed {
        let todayDay = IsoDay.epochDay(today) ?? 0
        let firstDay = todayDay - weeks * 7
        let routes = makeRoutes()
        var runs: [RunRecord] = []
        var plans: [String: [PreparedStep]] = [:]
        var loads: [Int: Double] = [:]
        var cpHistory: [CpHistoryPoint] = []
        var efforts: [Int: [EffortRecord]] = [:]

        for day in firstDay..<todayDay {
            let cp = cpOn(day: day, first: firstDay, last: todayDay)
            guard let workout = workout(on: day, first: firstDay, cp: cp), noise(day, 7) > -0.82 else { continue }
            let profile = powerProfile(workout.steps, cp: cp)
            let date = IsoDay.string(epochDay: day)
            let run = makeRun(day: day, date: date, workout: workout, profile: profile, cp: cp, isLatest: day == todayDay - 1)
            runs.append(run)
            plans[run.id] = workout.steps
            loads[day] = load(of: profile, cp: cp)
            if workout.family == .test {
                cpHistory.append(CpHistoryPoint(date: date, leveretCpWatts: cp.rounded(), strydCpWatts: (cp + 4).rounded(), runId: run.id))
            }
            for distance in BestEfforts.standardDistances where Double(distance) <= run.distanceM {
                let seconds = effortSeconds(distanceM: Double(distance), profile: profile) * (1 + 0.004 * noise(day, distance))
                efforts[distance, default: []].append(EffortRecord(distanceM: distance, elapsedSeconds: seconds.rounded(), date: date, runId: run.id))
            }
        }

        let currentCp = cpOn(day: todayDay, first: firstDay, last: todayDay)
        let monday = todayDay - IsoDay.mondayIndex(epochDay: todayDay)
        let runIds = Set(runs.map(\.id))
        let scheduled = (monday..<max(todayDay, monday + 7) + 7).compactMap { day -> ScheduledRun? in
            let cp = day < todayDay ? cpOn(day: day, first: firstDay, last: todayDay) : currentCp
            guard let workout = workout(on: day, first: firstDay, cp: cp) else { return nil }
            let date = IsoDay.string(epochDay: day)
            let runId = "demo-run-\(date)"
            let isDone = runIds.contains(runId)
            return ScheduledRun(
                id: "demo-plan-\(day)", date: date, source: workout.source, workout: workout.title, routeId: routes.first?.id,
                status: isDone ? .done : .planned, runId: isDone ? runId : nil, steps: workout.steps,
                totals: totals(of: workout.steps, cp: cp), origin: .plan, locked: !isDone && workout.family == .long
            )
        }
        let plan = makePlan(monday: monday)
        let points = runs.sorted { $0.startedAt < $1.startedAt }.map { run in
            (date: run.day, runId: run.id, cp: cpOn(day: IsoDay.epochDay(run.day) ?? todayDay, first: firstDay, last: todayDay))
        }
        let library = WorkoutLibrary(templates: DemoWorkouts.all(cp: currentCp).map { workout in
            WorkoutTemplate(
                id: workout.id, name: workout.name, family: workout.family, params: [], defaultWorkout: workout.title,
                defaultTotals: totals(of: workout.steps, cp: currentCp), defaultSteps: workout.steps
            )
        })

        return Seed(
            runs: runs.sorted { $0.startedAt > $1.startedAt },
            runPlans: plans,
            scheduled: scheduled,
            library: library,
            fitness: FitnessReport(latestCpWatts: currentCp.rounded(), powerSource: .pod, series: fitnessSeries(loads: loads, from: firstDay, to: todayDay), cpHistory: cpHistory),
            efforts: efforts,
            records: records(efforts, year: Int(today.prefix(4)) ?? 2026),
            shoes: makeShoes(runs: runs),
            routes: routes,
            stretches: makeStretches(runs: runs, routeId: routes.first?.id),
            watch: WatchLink(deviceId: "demo-watch", deviceLabel: "Apple Watch Ultra 3", expiresAt: Int64((todayDay + 60) * 86400) * 1000),
            recovery: (0..<30).map { offset in
                let day = todayDay - 29 + offset
                return RecoveryDay(
                    date: IsoDay.string(epochDay: day),
                    sleepHours: 7.2 + 0.6 * noise(day, 11),
                    restingHeartRate: (47 + 2.2 * noise(day, 12)).rounded(),
                    hrvMs: (62 + 7 * noise(day, 13)).rounded()
                )
            },
            plan: plan,
            cpWatts: currentCp,
            cpPoints: points
        )
    }

    /// A 12-week half marathon block that started 4 weeks ago, with a deload in every fourth week.
    private static func makePlan(monday: Int) -> TrainingPlan {
        let first = monday - 4 * 7
        let phases: [PlanPhase] = [.base, .base, .base, .base, .build, .build, .build, .build, .peak, .peak, .taper, .race]
        let weeks = phases.enumerated().map { index, phase in
            let deload = (index + 1) % 4 == 0
            let ramp = 300 + Double(index) * 22
            let load = phase == .taper ? 300 : phase == .race ? 220 : (deload ? ramp * 0.7 : ramp)
            let longRun = phase == .taper ? 14 : phase == .race ? 21.1 : (deload ? 14 : 14 + Double(index) * 0.8)
            return PlanBlockWeek(
                weekNumber: index + 1, startDate: IsoDay.string(epochDay: first + index * 7), phase: phase,
                loadBudget: load.rounded(), longRunKm: (longRun * 10).rounded() / 10, isDeload: deload
            )
        }
        return TrainingPlan(
            goalRace: GoalRace(name: "Half marathon", date: IsoDay.string(epochDay: first + 12 * 7 - 1), distanceKm: 21.0975, targetMinSec: 5520, targetMaxSec: 5640),
            blockWeeks: weeks,
            adaptations: [],
            updatedAt: Int64(first) * 86_400_000,
            changeSeq: 1
        )
    }

    /// The sessions of the demo account: this iPhone, a web browser and the paired watch.
    static func sessions(now: Date, watch: WatchLink?) -> [AccountSession] {
        let ms = Int64(now.timeIntervalSince1970 * 1000)
        let day: Int64 = 86_400_000
        var sessions = [
            AccountSession(id: "demo-session-phone", label: "iPhone", scope: .full, createdAt: ms - 40 * day, lastSeenAt: ms, current: true),
            AccountSession(id: "demo-session-web", label: "Safari on Mac", scope: .full, createdAt: ms - 12 * day, lastSeenAt: ms - 2 * day, current: false),
        ]
        if let watch {
            sessions.append(AccountSession(id: watch.deviceId, label: watch.deviceLabel, scope: .watch, createdAt: ms - 30 * day, lastSeenAt: ms - day / 2, expiresAt: watch.expiresAt, current: false))
        }
        return sessions
    }

    /// A small export archive for the demo account, with the header of `AccountExportDocument`.
    static func exportArchive(now: Date, runs: Int) -> Data {
        let text = #"{"version":1,"exportedAt":"\#(AccountDeletionStatus.format(now))","note":"Demo data, \#(runs) runs not included"}"#
        return Data(text.utf8)
    }

    /// Returns `detail` cut to `range` with the samples rebased to zero and every summary value of the kept part,
    /// as the server trims a run.
    ///
    /// The step results stay on the original timeline, as in the response of the server.
    static func trimmed(_ detail: RunDetail, to range: RunTrimRange) -> RunDetail {
        let columns = detail.columns
        let kept = columns.elapsedSec.indices.filter { columns.elapsedSec[$0] >= range.startSec && columns.elapsedSec[$0] <= range.endSec }
        func pick(_ values: [Double?]) -> [Double?] { values.isEmpty ? [] : kept.map { $0 < values.count ? values[$0] : nil } }
        let distances = pick(columns.distanceM)
        let base = distances.compactMap { $0 }.first ?? 0
        let trimmedColumns = RunColumns(
            elapsedSec: kept.map { columns.elapsedSec[$0] - range.startSec },
            powerW: pick(columns.powerW),
            heartRateBpm: pick(columns.heartRateBpm),
            speedMps: pick(columns.speedMps),
            altitudeM: pick(columns.altitudeM),
            distanceM: distances.map { $0.map { $0 - base } },
            lat: pick(columns.lat),
            lon: pick(columns.lon)
        )
        return RunDetail(
            run: summary(detail.run, full: columns.samples, kept: trimmedColumns.samples, seconds: range.durationSec),
            columns: trimmedColumns, stepResults: detail.stepResults, trim: range, canRestore: true
        )
    }

    /// The summary of the kept part of a run. No best value of a part is better than the value of the full run.
    private static func summary(_ original: RunRecord, full: RunSampleSet, kept: RunSampleSet, seconds: Int) -> RunRecord {
        var run = original
        run.durationSec = seconds
        run.distanceM = kept.distanceM.compactMap { $0 }.last ?? run.distanceM
        run.averageSpeedMps = seconds > 0 ? run.distanceM / Double(seconds) : nil
        run.averagePowerW = RunTrimMetrics.mean(kept.powerW)?.rounded()
        run.averageHeartRateBpm = RunTrimMetrics.mean(kept.heartRateBpm)?.rounded()
        func highest(_ values: [Double?], _ limit: Double?) -> Double? {
            values.compactMap { $0 }.max().map { min($0, limit ?? $0) }
        }
        run.maxPowerW = highest(kept.powerW, original.maxPowerW)
        run.maxHeartRateBpm = highest(kept.heartRateBpm, original.maxHeartRateBpm)
        if let gain = original.elevationGainM, let whole = RunTrimMetrics.elevationGain(full), whole > 0 {
            run.elevationGainM = (gain * (RunTrimMetrics.elevationGain(kept) ?? 0) / whole).rounded()
        }
        let steady = RunTrimMetrics.steadyEfficiency(kept)
        run.efficiencyWPerBpm = steady?.wattsPerBpm
        run.decouplingPct = original.decouplingPct == nil ? nil : steady?.decouplingPct
        let signature = RunTrimMetrics.signature(kept)
        run.signature64 = RunSignature(paceSecPerKm: signature.paceSecPerKm, heartRateBpm: signature.heartRateBpm)
        run.bestPowers = original.bestPowers.compactMap { point in
            RunTrimMetrics.bestPower(kept, durationSec: point.durationSec).map {
                PowerCurvePoint(durationSec: point.durationSec, watts: min(point.watts, $0.rounded()))
            }
        }
        return run
    }

    /// The 10 best efforts of each standard distance, and those of `year` among them.
    private static func records(_ efforts: [Int: [EffortRecord]], year: Int) -> RecordsReport {
        RecordsReport(year: year, distances: BestEfforts.standardDistances.map { distance in
            let list = BestEfforts.ranked(efforts[distance] ?? [], limit: 10).map(\.record)
            return DistanceRecordSet(distanceM: distance, allTime: list, currentYear: list.filter { $0.date.hasPrefix(String(year)) })
        })
    }

    /// The fitness series and the best efforts of the runs of `seed` that are still present, after the trims.
    static func totals(
        of seed: Seed, presentRunIds: Set<String>, trims: [(original: RunDetail, trimmed: RunDetail)]
    ) -> (fitness: FitnessReport, records: RecordsReport) {
        var fitness = seed.fitness
        let loads = Dictionary(fitness.series.map { ($0.date, $0.load) }, uniquingKeysWith: { first, _ in first })
        var loadChanges: [String: Double] = [:]
        for run in seed.runs where !presentRunIds.contains(run.id) {
            loadChanges[run.day, default: 0] -= loads[run.day] ?? 0
        }
        var efforts = seed.efforts.mapValues { $0.filter { presentRunIds.contains($0.runId) } }
        for trim in trims where presentRunIds.contains(trim.original.run.id) {
            let day = trim.original.run.day
            let cp = trim.original.run.strydCpWatts ?? 280
            let whole = RunTrimMetrics.load(trim.original.columns.samples, cp: cp)
            if whole > 0, let load = loads[day] {
                let kept = (load * RunTrimMetrics.load(trim.trimmed.columns.samples, cp: cp) / whole).rounded()
                loadChanges[day, default: 0] += kept - load
            }
            for (distance, list) in efforts {
                let seconds = RunTrimMetrics.fastestSeconds(trim.trimmed.columns.samples, meters: Double(distance))
                efforts[distance] = list.compactMap { record in
                    guard record.runId == trim.original.run.id else { return record }
                    return seconds.map {
                        EffortRecord(distanceM: distance, elapsedSeconds: max(record.elapsedSeconds, $0.rounded()), date: record.date, runId: record.runId)
                    }
                }
            }
        }
        fitness.series = FitnessModel.adjusted(fitness.series.map(\.day), loadChanges: loadChanges).map(FitnessPoint.init)
        fitness.cpHistory.removeAll { !presentRunIds.contains($0.runId) }
        return (fitness, records(efforts, year: seed.records.year))
    }

    /// Returns synthetic samples every 5 seconds for a demo run, along `route` when it has points.
    static func detail(for run: RunRecord, steps: [PreparedStep], route: RouteRecord?) -> RunDetail {
        let cp = run.strydCpWatts ?? 280
        let profile = steps.isEmpty ? Array(repeating: run.averagePowerW ?? 220, count: run.durationSec) : powerProfile(steps, cp: cp)
        let seed = Int(run.startedAt / 1000 / 86400)
        var elapsed: [Int] = []
        var power: [Double?] = []
        var heart: [Double?] = []
        var speed: [Double?] = []
        var distance: [Double?] = []
        var altitude: [Double?] = []
        var covered = 0.0
        var heartRate = 95.0
        for second in stride(from: 0, to: profile.count, by: 5) {
            let watts = profile[second] * (1 + 0.06 * noise(second + seed, 3))
            let targetHeart = heartRateFor(watts: profile[second], cp: cp)
            heartRate += (targetHeart - heartRate) * 0.12
            covered += 5 * profile[second] * metersPerSecondPerWatt
            elapsed.append(second)
            power.append(watts.rounded())
            heart.append((heartRate + 1.5 * noise(second, seed)).rounded())
            speed.append(watts * metersPerSecondPerWatt)
            distance.append(covered.rounded())
            altitude.append(4 + 6 * sin(covered / 900))
        }
        let path = route?.points ?? []
        let positions = positions(along: path, distances: distance.map { $0 ?? 0 })
        return RunDetail(run: run, columns: RunColumns(
            elapsedSec: elapsed,
            powerW: power,
            heartRateBpm: heart,
            speedMps: speed,
            altitudeM: altitude,
            distanceM: distance,
            lat: positions.map { Optional($0.lat) },
            lon: positions.map { Optional($0.lon) }
        ), planned: steps.isEmpty ? nil : PlannedForRun(
            scheduledRunId: "demo-plan-\(IsoDay.epochDay(run.day) ?? 0)", date: run.day,
            workout: workout(for: steps, cp: cp) ?? WorkoutTitle(name: run.family?.title ?? "Run", family: run.family ?? .easy),
            totals: totals(of: steps, cp: cp),
            route: route.map { PlannedForRun.Route(id: $0.id, name: $0.name, distanceM: $0.distanceM, polyline: $0.polyline) }
        ))
    }

    // MARK: Pattern

    private static func workout(on day: Int, first: Int, cp: Double) -> DemoWorkout? {
        let week = (day - first) / 7
        let catalogue = Dictionary(uniqueKeysWithValues: DemoWorkouts.all(cp: cp).map { ($0.id, $0) })
        switch IsoDay.mondayIndex(epochDay: day) {
        case 1: return catalogue[week % 4 == 3 ? "test-3-12" : (week % 2 == 0 ? "reps-5x3" : "reps-6x800")]
        case 2: return catalogue["easy-45"]
        case 3: return catalogue["steady-3x10"]
        case 5: return catalogue["easy-60"]
        case 6: return catalogue[week % 2 == 0 ? "long-18" : "long-24"]
        default: return nil
        }
    }

    /// The name of the demo workout with these steps.
    private static func workout(for steps: [PreparedStep], cp: Double) -> WorkoutTitle? {
        DemoWorkouts.all(cp: cp).first { $0.steps.map(\.end) == steps.map(\.end) }?.title
    }

    private static func cpOn(day: Int, first: Int, last: Int) -> Double {
        let progress = Double(day - first) / Double(max(1, last - first))
        return 268 + 18 * progress
    }

    /// The load of a run with the power `profile` at one value for each second.
    private static func load(of profile: [Double], cp: Double) -> Double {
        profile.reduce(0) { $0 + pow($1 / cp, 2) } / 3600 * 100
    }

    /// The planned totals of a demo workout, with each target held at its middle.
    private static func totals(of steps: [PreparedStep], cp: Double) -> PlannedTotals {
        let profile = powerProfile(steps, cp: cp)
        return PlannedTotals(
            seconds: Double(profile.count), distanceM: profile.reduce(0) { $0 + $1 * metersPerSecondPerWatt }.rounded(),
            load: load(of: profile, cp: cp).rounded()
        )
    }

    /// The power of each second of a workout, from the middle of each target.
    private static func powerProfile(_ steps: [PreparedStep], cp: Double) -> [Double] {
        var profile: [Double] = []
        for step in steps {
            let watts: Double
            switch step.target {
            case let .power(low, high): watts = (low + high) / 2
            default:
                if step.kind == .work, case let .time(seconds) = step.end {
                    watts = (cp + wPrime / seconds) * 0.99
                } else {
                    watts = cp * 0.62
                }
            }
            let seconds: Double
            switch step.end {
            case let .time(value): seconds = value
            case let .distance(meters): seconds = meters / (watts * metersPerSecondPerWatt)
            case .button: seconds = 60
            }
            profile += Array(repeating: watts, count: max(1, Int(seconds.rounded())))
        }
        return profile
    }

    private static func heartRateFor(watts: Double, cp: Double) -> Double {
        min(186, 85 + 80 * watts / cp)
    }

    private static func makeRun(day: Int, date: String, workout: DemoWorkout, profile: [Double], cp: Double, isLatest: Bool) -> RunRecord {
        let evening = IsoDay.mondayIndex(epochDay: day) == 3
        let startedAt = Int64(day * 86400 + (evening ? 18 * 3600 + 1800 : 7 * 3600 + 900)) * 1000
        let distance = profile.reduce(0) { $0 + $1 * metersPerSecondPerWatt }
        let averagePower = profile.reduce(0, +) / Double(profile.count)
        let isTest = workout.family == .test
        let bestPowers = effortDurations.compactMap { duration -> PowerCurvePoint? in
            guard duration <= profile.count else { return nil }
            // Below one minute the modelled curve flattens, as a sprint does not reach W' / t.
            let modelled = cp + wPrime / Double(max(duration, 60))
            let watts = isTest && duration <= 1200 ? modelled * 0.995 : min(modelled, maxMean(profile, over: duration))
            return PowerCurvePoint(durationSec: duration, watts: (watts * (1 + 0.006 * noise(day, duration))).rounded())
        }
        let signature = (0..<64).map { bucket -> (Double?, Double?) in
            let index = min(profile.count - 1, bucket * profile.count / 64)
            let watts = profile[index]
            let varied = watts * (1 + 0.04 * noise(day * 64 + bucket, 21))
            return ((1000 / (varied * metersPerSecondPerWatt)).rounded(), (heartRateFor(watts: varied, cp: cp) + Double(bucket) / 16).rounded())
        }
        let shoe: String = switch workout.family {
        case .reps, .test: "demo-shoe-race"
        case .long: "demo-shoe-daily"
        default: "demo-shoe-easy"
        }
        return RunRecord(
            id: "demo-run-\(date)",
            sourceId: "demo-\(date)",
            filename: "run_\(date).lvrr",
            startedAt: startedAt,
            durationSec: profile.count,
            distanceM: distance.rounded(),
            averagePowerW: averagePower.rounded(),
            maxPowerW: (profile.max() ?? averagePower).rounded() + 40,
            averageHeartRateBpm: heartRateFor(watts: averagePower, cp: cp).rounded(),
            maxHeartRateBpm: heartRateFor(watts: profile.max() ?? averagePower, cp: cp).rounded() + 4,
            averageSpeedMps: distance / Double(profile.count),
            averageCadenceSpm: 172 + 4 * noise(day, 5),
            elevationGainM: (40 + 30 * noise(day, 6)).rounded(),
            strydCpWatts: cp.rounded(),
            family: workout.family,
            title: nil,
            shoeId: isLatest ? nil : shoe,
            effort: isLatest ? nil : min(5, max(1, Int((3 + 1.4 * noise(day, 8)).rounded()))),
            note: nil,
            surface: workout.family == .long ? .mixed : .road,
            decouplingPct: workout.family == .long ? 3.1 + 1.5 * noise(day, 9) : nil,
            efficiencyWPerBpm: averagePower / heartRateFor(watts: averagePower, cp: cp),
            load: load(of: profile, cp: cp).rounded(),
            loadBasis: .criticalPower,
            powerSource: .pod,
            localDate: date,
            timeZone: "UTC",
            signature64: RunSignature(paceSecPerKm: signature.map(\.0), heartRateBpm: signature.map(\.1)),
            bestPowers: bestPowers,
            changeSeq: day
        )
    }

    /// The highest mean power over any window of `duration` seconds.
    private static func maxMean(_ profile: [Double], over duration: Int) -> Double {
        guard duration > 0, duration <= profile.count else { return 0 }
        var sum = profile.prefix(duration).reduce(0, +)
        var best = sum
        for index in duration..<profile.count {
            sum += profile[index] - profile[index - duration]
            best = max(best, sum)
        }
        return best / Double(duration)
    }

    /// The fastest time over `distanceM` in a run, from the best mean power over the matching time.
    private static func effortSeconds(distanceM: Double, profile: [Double]) -> Double {
        var seconds = distanceM / (profile.reduce(0, +) / Double(profile.count) * metersPerSecondPerWatt)
        for _ in 0..<3 {
            let watts = maxMean(profile, over: min(profile.count, max(1, Int(seconds))))
            seconds = distanceM / (watts * metersPerSecondPerWatt)
        }
        return seconds
    }

    private static func fitnessSeries(loads: [Int: Double], from first: Int, to last: Int) -> [FitnessPoint] {
        var fitness = 48.0
        var fatigue = 50.0
        return (first...last).map { day in
            let load = loads[day] ?? 0
            fitness = FitnessModel.nextAverage(fitness, load: load, days: FitnessModel.fitnessDays)
            fatigue = FitnessModel.nextAverage(fatigue, load: load, days: FitnessModel.fatigueDays)
            return FitnessPoint(date: IsoDay.string(epochDay: day), load: load.rounded(), fitness: fitness, fatigue: fatigue, form: fitness - fatigue)
        }
    }

    // MARK: Gear, routes and stretches

    private static func makeShoes(runs: [RunRecord]) -> [ShoeRecord] {
        func logged(_ id: String) -> Double {
            (runs.filter { $0.shoeId == id }.reduce(0) { $0 + $1.distanceM } / 1000).rounded()
        }
        return [
            ShoeRecord(id: "demo-shoe-daily", brand: "Saucony", model: "Endorphin Speed 4", customName: nil, startingKm: 120, limitKm: 700, loggedKm: logged("demo-shoe-daily"), defaultFamilies: [.long, .steadyHard], retiredAt: nil, changeSeq: 1),
            ShoeRecord(id: "demo-shoe-easy", brand: "Hoka", model: "Clifton 9", customName: nil, startingKm: 210, limitKm: 650, loggedKm: logged("demo-shoe-easy"), defaultFamilies: [.easy], retiredAt: nil, changeSeq: 1),
            ShoeRecord(id: "demo-shoe-race", brand: "Nike", model: "Vaporfly 3", customName: "Race day", startingKm: 0, limitKm: 400, loggedKm: logged("demo-shoe-race"), defaultFamilies: [.reps, .test], retiredAt: nil, changeSeq: 1),
            ShoeRecord(id: "demo-shoe-old", brand: "Hoka", model: "Clifton 8", customName: nil, startingKm: 640, limitKm: 650, loggedKm: 0, defaultFamilies: [], retiredAt: 1_750_000_000_000, changeSeq: 1),
        ]
    }

    private static func makeRoutes() -> [RouteRecord] {
        let centre = GeoPoint(lat: 52.0, lon: 5.0)
        let loop = (0...96).map { index -> GeoPoint in
            let angle = Double(index) / 96 * 2 * .pi
            let wobble = 1 + 0.08 * sin(angle * 5) + 0.05 * cos(angle * 3)
            return GeoPoint(lat: centre.lat + 0.0105 * wobble * sin(angle), lon: centre.lon + 0.0185 * wobble * cos(angle))
        }
        let river = (0...80).map { index -> GeoPoint in
            let t = Double(index) / 80
            return GeoPoint(lat: centre.lat - 0.004 + 0.012 * t + 0.0035 * sin(t * 9), lon: centre.lon + 0.025 + 0.06 * t)
        }
        // The profile climbs `climbs` times to `heightM`, so its gain is the climb of the route.
        func profile(_ points: [GeoPoint], climbs: Double, heightM: Double) -> RouteElevation {
            let length = RoutePolyline.lengthM(points)
            let shares = (0...120).map { Double($0) / 120 }
            return RouteElevation(
                source: "terrain", distanceM: shares.map { $0 * length },
                elevationM: shares.map { 8 + heightM * (1 - cos($0 * climbs * 2 * .pi)) / 2 }
            )
        }
        return [
            RouteRecord(
                id: "demo-route-park", name: "Park loop", distanceM: RoutePolyline.lengthM(loop).rounded(), elevationGainM: 38, shape: .loop,
                surfaceBreakdown: [BreakdownShare(label: "Asphalt", pct: 62), BreakdownShare(label: "Gravel", pct: 28), BreakdownShare(label: "Grass", pct: 10)],
                waytypeBreakdown: [BreakdownShare(label: "Path", pct: 55), BreakdownShare(label: "Cycleway", pct: 30), BreakdownShare(label: "Road", pct: 15)],
                polyline: RoutePolyline.encode(loop), changeSeq: 1, elevation: profile(loop, climbs: 2, heightM: 19)
            ),
            RouteRecord(
                id: "demo-route-river", name: "River path", distanceM: RoutePolyline.lengthM(river).rounded(), elevationGainM: 12, shape: .pointToPoint,
                surfaceBreakdown: [BreakdownShare(label: "Asphalt", pct: 80), BreakdownShare(label: "Gravel", pct: 20)],
                waytypeBreakdown: [BreakdownShare(label: "Cycleway", pct: 70), BreakdownShare(label: "Path", pct: 30)],
                polyline: RoutePolyline.encode(river), changeSeq: 1, elevation: profile(river, climbs: 3, heightM: 4)
            ),
        ]
    }

    private static func makeStretches(runs: [RunRecord], routeId: String?) -> [StretchRecord] {
        let recent = runs.sorted { $0.startedAt > $1.startedAt }.prefix(12)
        func attempts(_ stretchId: String, base: Double) -> [StretchAttemptRecord] {
            recent.enumerated().compactMap { index, run in
                guard index % 2 == 0 else { return nil }
                return StretchAttemptRecord(id: "\(stretchId)-\(run.id)", stretchId: stretchId, runId: run.id, date: run.day, elapsedSeconds: (base + 9 * noise(index, base.hashValue % 97)).rounded())
            }
        }
        return [
            StretchRecord(id: "demo-stretch-bridge", name: "Bridge climb", routeId: routeId, distanceM: 650, elevationGainM: 18, avgGradePct: 2.8, attempts: attempts("demo-stretch-bridge", base: 168), changeSeq: 1),
            StretchRecord(id: "demo-stretch-avenue", name: "Lime avenue", routeId: routeId, distanceM: 1000, elevationGainM: 2, avgGradePct: 0.2, attempts: attempts("demo-stretch-avenue", base: 228), changeSeq: 1),
        ]
    }

    /// The points at `distances` along `path`. The path repeats for a run longer than the path.
    private static func positions(along path: [GeoPoint], distances: [Double]) -> [GeoPoint] {
        guard path.count > 1 else { return [] }
        var cumulative = [0.0]
        for (lhs, rhs) in zip(path, path.dropFirst()) {
            cumulative.append((cumulative.last ?? 0) + RoutePolyline.distanceM(lhs, rhs))
        }
        let length = cumulative.last ?? 0
        guard length > 0 else { return [] }
        var segment = 0
        return distances.map { meters in
            let along = meters.truncatingRemainder(dividingBy: length)
            // A new lap starts the search at the first segment again.
            if along < cumulative[segment] { segment = 0 }
            while segment < cumulative.count - 2, cumulative[segment + 1] < along { segment += 1 }
            let start = path[segment]
            let end = path[segment + 1]
            let span = cumulative[segment + 1] - cumulative[segment]
            let share = span > 0 ? (along - cumulative[segment]) / span : 0
            return GeoPoint(lat: start.lat + (end.lat - start.lat) * share, lon: start.lon + (end.lon - start.lon) * share)
        }
    }

    /// A deterministic value from -1 to 1 for `index` and `salt`.
    private static func noise(_ index: Int, _ salt: Int) -> Double {
        let value = sin(Double(index) * 12.9898 + Double(salt) * 78.233) * 43758.5453
        return (value - value.rounded(.down)) * 2 - 1
    }
}
