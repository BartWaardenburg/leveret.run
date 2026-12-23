#!/usr/bin/env node
/**
 * Runs a command against one booted simulator, then shuts the simulator down.
 * One lock file serializes every boot on the Mac, so two sessions never hold
 * two booted simulators. `apps/ios/README.md` documents the protocol.
 */

import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const EXIT_USAGE = 64;
export const EXIT_SIMULATOR = 70;
export const EXIT_REFUSED = 75;

const SIGNAL_CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };

const USAGE = `Usage:
  node scripts/sim-run.mjs --device <name-or-udid> [--device ...] [options] -- <command> [args]
  node scripts/sim-run.mjs --temp <device-type> [options] -- <command> [args]
  node scripts/sim-run.mjs --device <name-or-udid> --hold <seconds>
  node scripts/sim-run.mjs status
  node scripts/sim-run.mjs stop

The devices run one after the other: boot, command, shutdown. The command gets
LEVERET_SIM_UDID and LEVERET_SIM_NAME, and each {udid} or {name} in its
arguments is replaced.

Options:
  --device <name-or-udid>  An existing simulator. Repeat it for a serial run.
  --temp <device-type>     Create a simulator of this type and delete it after the run.
  --hold <seconds>         Keep the simulator booted for this time instead of a command.
  --timeout <seconds>      Stop the command after this time (default 1800, 0 for no limit).
  --slim                   Turn off unneeded simulator daemons with simslim before the boot.
`;

const numberFrom = (value, fallback) => {
  const parsed = Number(value);
  return value !== undefined && value !== "" && Number.isFinite(parsed) ? parsed : fallback;
};

const settings = (env) => ({
  lockPath: env.LEVERET_SIM_LOCK ?? "/tmp/leveret-sim.lock",
  maxLoadPerCore: numberFrom(env.LEVERET_SIM_MAX_LOAD_PER_CORE, 1.5),
  minFreePercent: numberFrom(env.LEVERET_SIM_MIN_FREE_PERCENT, 15),
  bootTimeoutMs: numberFrom(env.LEVERET_SIM_BOOT_TIMEOUT_S, 300) * 1000,
  slimProfile: env.LEVERET_SIM_SLIM_PROFILE ?? resolve(ROOT, "apps/ios/simslim.json"),
});

const secondsFlag = (key, minimum) => (options, value, flag) => {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < minimum) {
    return `${flag} needs a number of seconds.`;
  }
  options[key] = seconds;
  return undefined;
};

const VALUE_FLAGS = {
  "--device": (options, value) => {
    options.targets.push({ kind: "existing", query: value });
  },
  "--temp": (options, value) => {
    options.targets.push({ kind: "temporary", deviceType: value });
  },
  "--hold": secondsFlag("hold", Number.MIN_VALUE),
  "--timeout": secondsFlag("timeout", 0),
};

const RUN_RULES = [
  [(options) => options.targets.length === 0, "Name one simulator with --device or --temp."],
  [
    (options) => options.hold !== undefined && options.command.length > 0,
    "Use --hold or a command, not the two together.",
  ],
  [
    (options) => options.hold === undefined && options.command.length === 0,
    "Give a command after `--`, or use --hold.",
  ],
  [
    (options) => options.hold !== undefined && options.targets.length > 1,
    "--hold takes one simulator.",
  ],
];

const readFlags = (flags, options) => {
  for (let index = 0; index < flags.length; index += 1) {
    const flag = flags[index];
    if (flag === "--slim") {
      options.slim = true;
      continue;
    }
    const handler = VALUE_FLAGS[flag];
    if (handler === undefined) {
      return `Unknown argument: ${flag}`;
    }
    index += 1;
    const value = flags[index];
    if (value === undefined || value.startsWith("--")) {
      return `${flag} needs a value.`;
    }
    const error = handler(options, value, flag);
    if (error !== undefined) {
      return error;
    }
  }
  return RUN_RULES.find(([broken]) => broken(options))?.[1];
};

export const parseArgs = (argv) => {
  const split = argv.indexOf("--");
  const flags = split === -1 ? argv : argv.slice(0, split);
  if (flags[0] === "status" || flags[0] === "stop") {
    return flags.length === 1 && split === -1
      ? { mode: flags[0] }
      : { error: `\`${flags[0]}\` takes no arguments.` };
  }
  const options = {
    mode: "run",
    targets: [],
    command: split === -1 ? [] : argv.slice(split + 1),
    hold: undefined,
    timeout: 1800,
    slim: false,
  };
  const error = readFlags(flags, options);
  return error === undefined ? options : { error };
};

const run = (command, args, timeout) => {
  const result = spawnSync(command, args, { encoding: "utf8", timeout });
  return {
    ok: result.status === 0,
    code: result.status,
    missing: result.error?.code === "ENOENT",
    stdout: result.stdout ?? "",
    stderr: (result.stderr ?? "").trim() || (result.error?.message ?? ""),
  };
};

const simctl = (args, timeout = 60_000) => run("xcrun", ["simctl", ...args], timeout);

export const listDevices = () => {
  const result = simctl(["list", "devices", "-j"]);
  if (!result.ok) {
    return { error: `simctl list failed: ${result.stderr}` };
  }
  const groups = Object.values(JSON.parse(result.stdout).devices ?? {});
  return { devices: groups.flat() };
};

const isBooted = (device) => device.state !== "Shutdown";

const describe = (device) => `${device.name} (${device.udid})`;

const LOCK_BUSY = 75;

/**
 * The lock is a kernel file lock of `lockf` (macOS) or `flock` (Linux). The
 * kernel frees it when the holder ends, also after `SIGKILL`, so a lock
 * never stays behind and no run has to judge a process identifier.
 */
const LOCK_TOOLS = [
  { tool: "lockf", flags: ["-k", "-s", "-t", "0"] },
  { tool: "flock", flags: ["-n", "-E", String(LOCK_BUSY)] },
];

const lockTool = () => LOCK_TOOLS.find(({ tool }) => !run(tool, [], 10_000).missing);

const infoPath = (config) => `${config.lockPath}.json`;

/** The holder file names the process and the simulator of the run that holds the lock. */
const readHolder = (config) =>
  readFile(infoPath(config), "utf8")
    .then((text) => JSON.parse(text))
    .catch(() => undefined);

const writeHolder = async (config, holder) => {
  const draft = `${infoPath(config)}.${process.pid}`;
  await writeFile(draft, `${JSON.stringify(holder)}\n`, { mode: 0o644 });
  await rename(draft, infoPath(config));
};

/**
 * The helper process holds the lock until its input closes. The input
 * closes when this process ends, so the lock has the lifetime of the run.
 * The helper has its own process group: `Ctrl-C` in the terminal does not
 * free the lock before the simulator is down.
 */
const holdLock = (config) =>
  new Promise((done) => {
    const found = lockTool();
    if (found === undefined) {
      done({ error: "The guard needs `lockf` or `flock`." });
      return;
    }
    const { tool, flags } = found;
    const helper = spawn(tool, [...flags, config.lockPath, "sh", "-c", "echo locked; exec cat"], {
      stdio: ["pipe", "pipe", "ignore"],
      detached: true,
    });
    helper.on("error", (error) => done({ error: `Cannot start ${tool}: ${error.message}` }));
    helper.on("exit", (code) =>
      done(code === LOCK_BUSY ? { busy: true } : { error: `${tool} ended with code ${code}.` }),
    );
    helper.stdout.once("data", () => {
      helper.unref();
      helper.stdout.unref();
      helper.stdin.unref();
      done({ release: () => helper.stdin.end() });
    });
  });

/**
 * A holder file without a held lock comes from a run that ended without
 * cleanup. It names the simulator that the run left booted. The new holder
 * shuts that simulator down, and deletes it when it was temporary.
 */
const recoverCrashed = (holder, log) => {
  if (typeof holder?.udid !== "string") {
    return;
  }
  log(`The earlier run (pid ${holder.pid}) ended without cleanup. Shutting down ${holder.udid}.`);
  simctl(["shutdown", holder.udid]);
  if (holder.temporary === true) {
    simctl(["delete", holder.udid]);
  }
};

export const acquireLock = async (config, log) => {
  const held = await holdLock(config);
  if (held.busy === true) {
    return { held: (await readHolder(config)) ?? {} };
  }
  if (held.error !== undefined) {
    return { error: held.error };
  }
  const earlier = await readHolder(config);
  const lock = { pid: process.pid };
  await writeHolder(config, lock);
  recoverCrashed(earlier, log);
  return { lock, release: held.release };
};

/** Frees the lock. The holder file goes first, so no run takes its content for a crash. */
const releaseLock = (config, taken) => {
  rmSync(infoPath(config), { force: true });
  taken.release();
};

const sysctl = (name) => {
  const result = run("sysctl", ["-n", name], 10_000);
  return result.ok ? result.stdout.trim() : "";
};

const PRESSURE_CHECKS = [
  () => {
    const level = Number(sysctl("kern.memorystatus_vm_pressure_level"));
    return level >= 2 ? `macOS reports memory pressure level ${level} (1 is normal).` : undefined;
  },
  (config) => {
    const free = sysctl("kern.memorystatus_level");
    return free !== "" && Number(free) < config.minFreePercent
      ? `Only ${free}% of the memory is free (minimum ${config.minFreePercent}%).`
      : undefined;
  },
  (config) => {
    const load = Number(sysctl("vm.loadavg").replace(/[{}]/g, "").trim().split(/\s+/)[0]);
    const cores = Number(sysctl("hw.ncpu"));
    return Number.isFinite(load) && cores > 0 && load / cores > config.maxLoadPerCore
      ? `The load is ${load} on ${cores} cores (maximum ${config.maxLoadPerCore} for each core).`
      : undefined;
  },
];

export const hostPressure = (config) => {
  for (const check of PRESSURE_CHECKS) {
    const refusal = check(config);
    if (refusal !== undefined) {
      return refusal;
    }
  }
  return undefined;
};

const resolveTarget = (target, devices) => {
  const matches = devices.filter(
    (device) =>
      device.isAvailable !== false &&
      (device.udid === target.query || device.name === target.query),
  );
  if (matches.length === 1) {
    return { device: { udid: matches[0].udid, name: matches[0].name, temporary: false } };
  }
  return {
    code: EXIT_USAGE,
    error:
      matches.length === 0
        ? `No available simulator has the name or UDID "${target.query}".`
        : `${matches.length} simulators have the name "${target.query}". Use the UDID.`,
  };
};

const createTemporary = (target) => {
  const name = `leveret-tmp-${process.pid}`;
  const created = simctl(["create", name, target.deviceType]);
  return created.ok
    ? { device: { udid: created.stdout.trim(), name, temporary: true } }
    : { code: EXIT_SIMULATOR, error: `simctl create failed: ${created.stderr}` };
};

/**
 * Checks the host, then names the device of the target. The run holds the
 * lock here, so each booted simulator belongs to a process outside the guard.
 */
const prepareDevice = (target, config) => {
  const refusal = hostPressure(config);
  if (refusal !== undefined) {
    return { code: EXIT_REFUSED, error: `The Mac is too busy for a simulator. ${refusal}` };
  }
  const listed = listDevices();
  if (listed.error !== undefined) {
    return { code: EXIT_SIMULATOR, error: listed.error };
  }
  const booted = listed.devices.filter(isBooted);
  if (booted.length > 0) {
    return {
      code: EXIT_REFUSED,
      error: `Another simulator is booted: ${booted.map(describe).join(", ")}. Shut it down, or run \`node scripts/sim-run.mjs stop\`.`,
    };
  }
  return target.kind === "temporary"
    ? createTemporary(target)
    : resolveTarget(target, listed.devices);
};

/** Boots one time. A failed boot ends the run, so no loop boots a simulator again. */
const bootDevice = (device, slim, config) => {
  if (slim) {
    const slimmed = run(
      "simslim",
      ["on", device.udid, "--no-boot", "--profile", config.slimProfile],
      config.bootTimeoutMs,
    );
    if (!slimmed.ok) {
      return `simslim failed: ${slimmed.stderr}`;
    }
  }
  const boot = simctl(["boot", device.udid], config.bootTimeoutMs);
  const ready = boot.ok ? simctl(["bootstatus", device.udid, "-b"], config.bootTimeoutMs) : boot;
  return ready.ok ? undefined : `The boot of ${describe(device)} failed: ${ready.stderr}`;
};

/** `kill` reports a process that already ended with an exit code, where `process.kill` throws. */
const sendSignal = (target, signal) => {
  run("kill", [`-${signal.replace("SIG", "")}`, "--", String(target)], 10_000);
};

const killGroup = (child, signal) => {
  if (child?.pid !== undefined) {
    sendSignal(-child.pid, signal);
  }
};

/**
 * Holds the booted device, the running command and the lock of one run.
 * `release` runs on each exit path, also on a signal.
 */
const createSession = (config, taken, log) => {
  const session = {
    active: undefined,
    child: undefined,
    signal: undefined,
    wake: undefined,
    released: false,
  };

  session.activate = async (device) => {
    session.active = device;
    await writeHolder(config, { ...taken.lock, ...device });
  };

  session.teardown = () => {
    const device = session.active;
    if (device === undefined) {
      return true;
    }
    session.active = undefined;
    const stopped = simctl(["shutdown", device.udid]);
    const after = listDevices().devices?.find((entry) => entry.udid === device.udid);
    const down = after === undefined || !isBooted(after);
    if (!down) {
      log(`${describe(device)} did not shut down: ${stopped.stderr}`);
    }
    if (device.temporary) {
      simctl(["delete", device.udid]);
    }
    return down;
  };

  // The holder file stays when a simulator did not shut down. The next run
  // then reads the UDID from it and shuts that simulator down first.
  session.release = () => {
    if (session.released) {
      return;
    }
    session.released = true;
    killGroup(session.child, "SIGKILL");
    if (session.teardown()) {
      releaseLock(config, taken);
    } else {
      taken.release();
    }
  };

  session.onSignal = (signal) => {
    session.signal ??= signal;
    killGroup(session.child, signal);
    setTimeout(() => killGroup(session.child, "SIGKILL"), 10_000).unref();
    session.wake?.();
  };

  for (const signal of Object.keys(SIGNAL_CODES)) {
    process.on(signal, () => session.onSignal(signal));
  }
  process.on("exit", session.release);
  return session;
};

const substitute = (command, device) =>
  command.map((part) => part.replaceAll("{udid}", device.udid).replaceAll("{name}", device.name));

const runCommand = (session, device, options, env, log) =>
  new Promise((done) => {
    const [command, ...args] = substitute(options.command, device);
    const child = spawn(command, args, {
      stdio: "inherit",
      detached: true,
      env: { ...env, LEVERET_SIM_UDID: device.udid, LEVERET_SIM_NAME: device.name },
    });
    session.child = child;
    const limit =
      options.timeout > 0
        ? setTimeout(() => {
            log(`The command passed the limit of ${options.timeout} s.`);
            killGroup(child, "SIGKILL");
          }, options.timeout * 1000)
        : undefined;
    const finish = (code) => {
      clearTimeout(limit);
      session.child = undefined;
      done(code);
    };
    child.on("error", (error) => {
      log(`Cannot start ${command}: ${error.message}`);
      finish(127);
    });
    child.on("exit", (code, signal) => finish(code ?? (signal === null ? 1 : 137)));
  });

const hold = (session, seconds) =>
  new Promise((done) => {
    const timer = setTimeout(done, seconds * 1000);
    session.wake = () => {
      clearTimeout(timer);
      done();
    };
  });

const runTarget = async (target, context) => {
  const { session, options, config, env, log } = context;
  const prepared = prepareDevice(target, config);
  if (prepared.error !== undefined) {
    log(prepared.error);
    return prepared.code;
  }
  const device = prepared.device;
  await session.activate(device);
  log(`Booting ${describe(device)}.`);
  const failure = bootDevice(device, options.slim, config);
  if (failure !== undefined) {
    log(failure);
    return EXIT_SIMULATOR;
  }
  if (session.signal !== undefined) {
    return 0;
  }
  if (options.hold === undefined) {
    return runCommand(session, device, options, env, log);
  }
  log(`${describe(device)} stays booted for ${options.hold} s.`);
  await hold(session, options.hold);
  return 0;
};

const finalCode = (code, session, down) => {
  if (session.signal !== undefined) {
    return SIGNAL_CODES[session.signal];
  }
  return code === 0 && !down ? EXIT_SIMULATOR : code;
};

const refusalOf = (taken, config) => {
  if (taken.held === undefined) {
    return { code: EXIT_SIMULATOR, message: taken.error };
  }
  const who = taken.held.pid === undefined ? "Another run" : `Pid ${taken.held.pid}`;
  const what = taken.held.name === undefined ? "" : ` with ${taken.held.name}`;
  return {
    code: EXIT_REFUSED,
    message: `${who} holds ${config.lockPath}${what}. Wait for it, or run \`node scripts/sim-run.mjs stop\`.`,
  };
};

const runMode = async (options, config, env, log) => {
  if (options.slim && run("simslim", ["version"], 10_000).missing) {
    log("--slim needs simslim. See the simulator section of apps/ios/README.md.");
    return EXIT_USAGE;
  }
  const taken = await acquireLock(config, log);
  if (taken.lock === undefined) {
    const refusal = refusalOf(taken, config);
    log(refusal.message);
    return refusal.code;
  }
  const session = createSession(config, taken, log);
  const context = { session, options, config, env, log };
  let code = 0;
  for (const target of options.targets) {
    code = finalCode(await runTarget(target, context), session, session.teardown());
    if (code !== 0) {
      break;
    }
  }
  session.release();
  return code;
};

const isLocked = (config) => {
  const found = lockTool();
  return (
    found !== undefined &&
    run(found.tool, [...found.flags, config.lockPath, "true"], 10_000).code === LOCK_BUSY
  );
};

const statusMode = async (config) => {
  const locked = isLocked(config);
  const holder = locked ? ((await readHolder(config)) ?? null) : null;
  const booted = (listDevices().devices ?? []).filter(isBooted).map(describe);
  process.stdout.write(`${JSON.stringify({ lock: locked ? "held" : "free", holder, booted })}\n`);
  return 0;
};

/**
 * Ends the run of the holder. Without a holder, it shuts down each
 * simulator, which also stops one that a process outside the guard booted.
 */
const stopMode = async (config, log) => {
  const taken = await acquireLock(config, log);
  if (taken.lock === undefined) {
    if (taken.held?.pid === undefined) {
      log(refusalOf(taken, config).message);
      return EXIT_REFUSED;
    }
    log(`Stopping the run of pid ${taken.held.pid}.`);
    sendSignal(taken.held.pid, "SIGTERM");
    return 0;
  }
  const stopped = simctl(["shutdown", "all"]);
  releaseLock(config, taken);
  log(stopped.ok ? "All simulators are shut down." : `simctl shutdown failed: ${stopped.stderr}`);
  return stopped.ok ? 0 : EXIT_SIMULATOR;
};

export const main = async (argv, env = process.env) => {
  const log = (message) => process.stderr.write(`sim-run: ${message}\n`);
  const options = parseArgs(argv);
  if (options.error !== undefined) {
    log(options.error);
    process.stderr.write(USAGE);
    return EXIT_USAGE;
  }
  const config = settings(env);
  if (options.mode === "status") {
    return statusMode(config);
  }
  if (options.mode === "stop") {
    return stopMode(config, log);
  }
  return runMode(options, config, env, log);
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
