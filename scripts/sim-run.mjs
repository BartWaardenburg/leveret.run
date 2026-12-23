#!/usr/bin/env node
/**
 * Runs a command against one booted simulator, then shuts the simulator down.
 * One lock file serializes every boot on the Mac, so two sessions never hold
 * two booted simulators. `apps/ios/README.md` documents the protocol.
 */

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { lstat, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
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

/**
 * The lock and the holder file are in a directory of the user. The holder
 * file names a process group to end and a simulator to delete, so no other
 * user must be able to write it.
 */
const DEFAULT_LOCK_DIR = join(
  homedir(),
  process.platform === "darwin" ? "Library/Caches" : ".cache",
  "leveret",
);

const numberFrom = (value, fallback) => {
  const parsed = Number(value);
  return value !== undefined && value !== "" && Number.isFinite(parsed) ? parsed : fallback;
};

const settings = (env) => ({
  lockPath: env.LEVERET_SIM_LOCK ?? join(DEFAULT_LOCK_DIR, "sim.lock"),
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

/**
 * Runs a tool without a block of the event loop, so a signal during a long
 * boot gets its handler. `track` gets the process, and `undefined` at its end.
 */
const exec = (command, args, timeout, track) =>
  new Promise((done) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    const output = { stdout: "", stderr: "" };
    child.stdout.on("data", (chunk) => {
      output.stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output.stderr += chunk;
    });
    const limit = setTimeout(() => child.kill("SIGKILL"), timeout);
    track?.(child);
    const finish = (code, message, missing) => {
      clearTimeout(limit);
      track?.(undefined);
      done({
        ok: code === 0,
        code,
        missing,
        stdout: output.stdout,
        stderr: output.stderr.trim() || message,
      });
    };
    child.on("error", (error) => finish(null, error.message, error.code === "ENOENT"));
    child.on("close", (code, signal) =>
      finish(code, signal === null ? "" : `ended by ${signal}`, false),
    );
  });

const simctl = (args, timeout = 60_000, track) =>
  exec("xcrun", ["simctl", ...args], timeout, track);

export const listDevices = async () => {
  const result = await simctl(["list", "devices", "-j"]);
  if (!result.ok) {
    return { error: `simctl list failed: ${result.stderr}` };
  }
  return Promise.resolve(result.stdout)
    .then((text) => ({ devices: Object.values(JSON.parse(text).devices ?? {}).flat() }))
    .catch(() => ({ error: "simctl list gave no JSON." }));
};

const isBooted = (device) => device.state !== "Shutdown";

const describe = (device) => `${device.name} (${device.udid})`;

/**
 * The start time separates a process of a run from another process that got
 * the same identifier later.
 */
const processStart = async (pid) => {
  const result = await exec("ps", ["-o", "lstart=", "-p", String(pid)], 10_000);
  return result.ok ? result.stdout.trim() : "";
};

const isSameProcess = async (pid, started) =>
  Number.isInteger(pid) &&
  pid > 1 &&
  typeof started === "string" &&
  started !== "" &&
  (await processStart(pid)) === started;

/** `kill` reports a process that already ended with an exit code, where `process.kill` throws. */
const sendSignal = async (target, signal) =>
  (await exec("kill", [`-${signal.replace("SIG", "")}`, "--", String(target)], 10_000)).ok;

const LOCK_BUSY = 75;

/**
 * The lock is a kernel file lock of `lockf` (macOS) or `flock` (Linux). The
 * kernel frees it when the holder ends, also after `SIGKILL`, so a lock
 * never stays behind.
 */
const LOCK_TOOLS = [
  { tool: "lockf", flags: ["-k", "-s", "-t", "0"] },
  { tool: "flock", flags: ["-n", "-E", String(LOCK_BUSY)] },
];

const lockTool = async () => {
  for (const candidate of LOCK_TOOLS) {
    if (!(await exec(candidate.tool, [], 10_000)).missing) {
      return candidate;
    }
  }
  return undefined;
};

const infoPath = (config) => `${config.lockPath}.json`;

const isPrivate = (info) => info.uid === process.getuid() && (info.mode & 0o022) === 0;

/** Makes the directory of the lock. Returns the text of a failure when it is not private. */
const lockDirProblem = async (config) => {
  const dir = dirname(config.lockPath);
  await mkdir(dir, { recursive: true, mode: 0o700 }).catch(() => undefined);
  const info = await stat(dir).catch(() => undefined);
  return info?.isDirectory() === true && isPrivate(info)
    ? undefined
    : `${dir} must be a directory of this user that no other user can write.`;
};

/**
 * The holder file names the process, the simulator and the command of the
 * run that holds the lock. A run removes it only after a complete cleanup.
 * A link, or a file that another user owns or can write, gives a failure.
 */
const readHolder = async (config) => {
  const info = await lstat(infoPath(config)).catch(() => undefined);
  if (info === undefined) {
    return {};
  }
  if (!info.isFile() || !isPrivate(info)) {
    return { error: `The holder file ${infoPath(config)} is not a private file of this user.` };
  }
  const holder = await readFile(infoPath(config), "utf8")
    .then((text) => JSON.parse(text))
    .catch(() => undefined);
  return { holder };
};

const writeHolder = async (config, holder) => {
  const draft = `${infoPath(config)}.${process.pid}`;
  await writeFile(draft, `${JSON.stringify(holder)}\n`, { mode: 0o644 });
  await rename(draft, infoPath(config));
};

/**
 * The helper process holds the lock until its input closes. This process
 * and the command of the run hold that input, so the lock stays until the
 * two are gone, also after `SIGKILL` of this process. The helper has its
 * own process group: `Ctrl-C` in the terminal does not free the lock.
 */
const holdLock = async (config) => {
  const problem = await lockDirProblem(config);
  if (problem !== undefined) {
    return { error: problem };
  }
  const found = await lockTool();
  if (found === undefined) {
    return { error: "The guard needs `lockf` or `flock`." };
  }
  const { tool, flags } = found;
  return new Promise((done) => {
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
      done({ release: () => helper.stdin.end(), pipe: helper.stdin });
    });
  });
};

/**
 * Shuts one simulator down and reads the inventory to confirm it. `simctl
 * shutdown` fails for a simulator that is already down, so only the
 * inventory counts. Returns the text of a failure.
 */
const cleanDevice = async (device, remove) => {
  await simctl(["shutdown", device.udid]);
  const listed = await listDevices();
  if (listed.error !== undefined) {
    return listed.error;
  }
  const after = listed.devices.find((entry) => entry.udid === device.udid);
  if (after !== undefined && isBooted(after)) {
    return `${describe(device)} did not shut down.`;
  }
  if (!remove || after === undefined) {
    return undefined;
  }
  const deleted = await simctl(["delete", device.udid]);
  return deleted.ok ? undefined : `simctl delete failed for ${describe(device)}: ${deleted.stderr}`;
};

const TEMP_NAME = /^leveret-sim-tmp-\d+-[0-9a-f]{8}$/;

/**
 * The cleanup steps for the holder file of a run that ended without
 * cleanup. Only a simulator that has the temporary name of that run in the
 * inventory is deleted. The recorded UDID alone gives a shutdown, so a
 * wrong record cannot delete a permanent simulator.
 */
export const recoveryPlan = (holder, devices) => {
  const named = TEMP_NAME.test(holder.tempName ?? "")
    ? devices.filter((device) => device.name === holder.tempName)
    : [];
  const steps = named.map((device) => ({ device, remove: true }));
  const recorded = devices.find((device) => device.udid === holder.udid);
  if (recorded !== undefined && !named.includes(recorded)) {
    steps.push({ device: recorded, remove: false, refused: holder.temporary === true });
  }
  return steps;
};

const groupIsGone = async (command, ms) => {
  for (let waited = 0; waited < ms; waited += 100) {
    if (!(await isSameProcess(command.pgid, command.started))) {
      return true;
    }
    await delay(100);
  }
  return false;
};

/** Ends the command of an earlier run when its first process still lives. */
const endCommand = async (command) => {
  if (!(await isSameProcess(command?.pgid, command?.started))) {
    return undefined;
  }
  await sendSignal(-command.pgid, "SIGTERM");
  if (await groupIsGone(command, 10_000)) {
    return undefined;
  }
  await sendSignal(-command.pgid, "SIGKILL");
  return (await groupIsGone(command, 5_000))
    ? undefined
    : `The command of the earlier run (process group ${command.pgid}) did not end.`;
};

const recoverDevices = async (holder, log) => {
  if (holder.udid === undefined && holder.tempName === undefined) {
    return undefined;
  }
  const listed = await listDevices();
  if (listed.error !== undefined) {
    return listed.error;
  }
  for (const step of recoveryPlan(holder, listed.devices)) {
    if (step.refused) {
      log(`${describe(step.device)} does not have the temporary name of that run. It stays.`);
    }
    const failure = await cleanDevice(step.device, step.remove);
    if (failure !== undefined) {
      return failure;
    }
  }
  return undefined;
};

/**
 * A holder file without a held lock comes from a run that ended without
 * cleanup. Returns the text of a failure, and the holder file then stays.
 */
const recoverCrashed = async (holder, log) => {
  if (holder === undefined) {
    return undefined;
  }
  log(`The earlier run (pid ${holder.pid}) ended without cleanup.`);
  return (await endCommand(holder.command)) ?? recoverDevices(holder, log);
};

export const acquireLock = async (config, log) => {
  const held = await holdLock(config);
  if (held.error !== undefined) {
    return { error: held.error };
  }
  const earlier = await readHolder(config);
  if (held.busy === true) {
    return { held: earlier.holder ?? {} };
  }
  const failure =
    earlier.error ??
    (await recoverCrashed(earlier.holder, log).then((text) =>
      text === undefined ? undefined : `The cleanup after the earlier run failed. ${text}`,
    ));
  if (failure !== undefined) {
    held.release();
    return { error: failure };
  }
  const lock = { pid: process.pid, started: await processStart(process.pid) };
  await writeHolder(config, lock);
  return { lock, release: held.release, pipe: held.pipe };
};

/** Frees the lock. The holder file goes first, so no run takes its content for a crash. */
const releaseLock = (config, taken) => {
  rmSync(infoPath(config), { force: true });
  taken.release();
};

const probe = async (name) => {
  const result = await exec("sysctl", ["-n", name], 10_000);
  const first = result.stdout.replace(/[{}]/g, "").trim().split(/\s+/)[0];
  return result.ok && first !== "" ? Number(first) : Number.NaN;
};

const PROBES = [
  "kern.memorystatus_vm_pressure_level",
  "kern.memorystatus_level",
  "vm.loadavg",
  "hw.ncpu",
];

const PRESSURE_RULES = [
  ([level]) =>
    level >= 2 ? `macOS reports memory pressure level ${level} (1 is normal).` : undefined,
  ([, free], config) =>
    free < config.minFreePercent
      ? `Only ${free}% of the memory is free (minimum ${config.minFreePercent}%).`
      : undefined,
  ([, , load, cores], config) =>
    cores <= 0 || load / cores > config.maxLoadPerCore
      ? `The load is ${load} on ${cores} cores (maximum ${config.maxLoadPerCore} for each core).`
      : undefined,
];

/** Returns the reason to refuse a boot. A probe without an answer is such a reason. */
export const hostPressure = async (config) => {
  const values = [];
  for (const name of PROBES) {
    const value = await probe(name);
    if (!Number.isFinite(value)) {
      return `Cannot read \`sysctl ${name}\`.`;
    }
    values.push(value);
  }
  for (const rule of PRESSURE_RULES) {
    const refusal = rule(values, config);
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

/**
 * The holder file gets the name before `simctl create` runs. A run that
 * ends during the creation then leaves a name that the next run can find.
 */
const createTemporary = async (target, session) => {
  const tempName = `leveret-sim-tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  await session.note({ tempName, temporary: true });
  const created = await simctl(["create", tempName, target.deviceType], 60_000, session.track);
  return created.ok
    ? { device: { udid: created.stdout.trim(), name: tempName, temporary: true, tempName } }
    : { code: EXIT_SIMULATOR, error: `simctl create failed: ${created.stderr}` };
};

/**
 * Checks the host, then names the device of the target. The run holds the
 * lock here, so each booted simulator belongs to a process outside the guard.
 */
const prepareDevice = async (target, config, session) => {
  const refusal = await hostPressure(config);
  if (refusal !== undefined) {
    return { code: EXIT_REFUSED, error: `The Mac is too busy for a simulator. ${refusal}` };
  }
  const listed = await listDevices();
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
    ? createTemporary(target, session)
    : resolveTarget(target, listed.devices);
};

/**
 * Boots one time. A failed boot ends the run, so no loop boots a simulator
 * again. A signal ends the step that runs, and no later step starts.
 */
const bootDevice = async (device, slim, config, session) => {
  const steps = [
    ...(slim
      ? [["simslim", ["on", device.udid, "--no-boot", "--profile", config.slimProfile]]]
      : []),
    ["xcrun", ["simctl", "boot", device.udid]],
    ["xcrun", ["simctl", "bootstatus", device.udid, "-b"]],
  ];
  for (const [command, args] of steps) {
    if (session.signal !== undefined) {
      return undefined;
    }
    const result = await exec(command, args, config.bootTimeoutMs, session.track);
    if (!result.ok && session.signal === undefined) {
      return `The boot of ${describe(device)} failed at \`${args.slice(0, 2).join(" ")}\`: ${result.stderr}`;
    }
  }
  return undefined;
};

/**
 * Holds the booted device, the running command and the lock of one run.
 * The holder file follows each change, so a later run can clean up.
 */
const createSession = (config, taken, log) => {
  const session = {
    active: undefined,
    child: undefined,
    command: undefined,
    tool: undefined,
    signal: undefined,
    wake: undefined,
    released: false,
    clean: true,
    notes: {},
  };

  const save = () =>
    writeHolder(config, {
      ...taken.lock,
      ...session.notes,
      ...session.active,
      command: session.command,
    });

  session.note = async (notes) => {
    session.notes = notes;
    await save();
  };

  session.activate = async (device) => {
    session.active = device;
    await save();
  };

  session.setCommand = async (command) => {
    session.command = command;
    await save();
  };

  session.track = (tool) => {
    session.tool = tool;
  };

  // Returns the text of a failure. The device then stays in the holder file.
  session.teardown = async () => {
    const device = session.active;
    if (device === undefined) {
      return undefined;
    }
    const failure = await cleanDevice(device, device.temporary);
    if (failure !== undefined) {
      session.clean = false;
      log(failure);
      return failure;
    }
    session.active = undefined;
    session.notes = {};
    await save();
    return undefined;
  };

  session.release = async () => {
    if (session.released) {
      return;
    }
    const failure = await session.teardown();
    session.released = true;
    if (failure === undefined && session.clean) {
      releaseLock(config, taken);
    } else {
      taken.release();
    }
  };

  session.onSignal = (signal) => {
    session.signal ??= signal;
    const child = session.child;
    if (child?.pid !== undefined) {
      void sendSignal(-child.pid, signal);
      setTimeout(() => void sendSignal(-child.pid, "SIGKILL"), 10_000).unref();
    }
    session.tool?.kill("SIGTERM");
    session.wake?.();
  };

  for (const signal of Object.keys(SIGNAL_CODES)) {
    process.on(signal, () => session.onSignal(signal));
  }
  // An exit without `release` comes from an error in this script. The
  // holder file stays, so the next run completes the cleanup.
  process.on("exit", () => {
    if (!session.released && session.active !== undefined) {
      spawnSync("xcrun", ["simctl", "shutdown", session.active.udid], { timeout: 60_000 });
    }
  });
  return session;
};

const substitute = (command, device) =>
  command.map((part) =>
    part.replaceAll("{udid}", () => device.udid).replaceAll("{name}", () => device.name),
  );

/** Waits for a line on file 4, then becomes the command. Without the line, it starts nothing. */
const GATE = 'read -r _ <&4 || exit 1; exec 4<&-; exec "$@"';

/**
 * The command gets the input of the lock helper as file 3. The lock then
 * stays while the command lives, also when this process is gone. The
 * command starts only after the holder file has its process group, so a
 * later run can always find and end it.
 */
const runCommand = (context, device) =>
  new Promise((done) => {
    const { session, options, env, log, taken } = context;
    const command = substitute(options.command, device);
    const child = spawn("sh", ["-c", GATE, "sh", ...command], {
      stdio: ["inherit", "inherit", "inherit", taken.pipe, "pipe"],
      detached: true,
      env: { ...env, LEVERET_SIM_UDID: device.udid, LEVERET_SIM_NAME: device.name },
    });
    session.child = child;
    const limit =
      options.timeout > 0
        ? setTimeout(() => {
            log(`The command passed the limit of ${options.timeout} s.`);
            void sendSignal(-child.pid, "SIGKILL");
          }, options.timeout * 1000)
        : undefined;
    const finish = (code) => {
      clearTimeout(limit);
      session.child = undefined;
      void session.setCommand(undefined).then(() => done(code));
    };
    child.on("error", (error) => {
      log(`Cannot start ${command[0]}: ${error.message}`);
      finish(127);
    });
    child.on("exit", (code, signal) => finish(code ?? (signal === null ? 1 : 137)));
    const gate = child.stdio[4];
    gate.on("error", () => undefined);
    void processStart(child.pid)
      .then((started) =>
        session.child === child ? session.setCommand({ pgid: child.pid, started }) : undefined,
      )
      .then(() => gate.end(session.signal === undefined ? "go\n" : ""));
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
  const { session, options, config, log } = context;
  const prepared = await prepareDevice(target, config, session);
  if (prepared.error !== undefined) {
    log(prepared.error);
    return prepared.code;
  }
  const device = prepared.device;
  await session.activate(device);
  log(`Booting ${describe(device)}.`);
  const failure = await bootDevice(device, options.slim, config, session);
  if (failure !== undefined) {
    log(failure);
    return EXIT_SIMULATOR;
  }
  if (session.signal !== undefined) {
    return 0;
  }
  if (options.hold === undefined) {
    return runCommand(context, device);
  }
  log(`${describe(device)} stays booted for ${options.hold} s.`);
  await hold(session, options.hold);
  return 0;
};

const finalCode = (code, session, failure) => {
  if (session.signal !== undefined) {
    return SIGNAL_CODES[session.signal];
  }
  return code === 0 && failure !== undefined ? EXIT_SIMULATOR : code;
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
  if (options.slim && (await exec("simslim", ["version"], 10_000)).missing) {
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
  const context = { session, options, config, env, log, taken };
  let code = 0;
  for (const target of options.targets) {
    const result = await runTarget(target, context);
    code = finalCode(result, session, await session.teardown());
    if (code !== 0) {
      break;
    }
  }
  await session.release();
  return code;
};

const statusMode = async (config, log) => {
  const found = await lockTool();
  const listed = await listDevices();
  const failure =
    (await lockDirProblem(config)) ??
    (found === undefined ? "The guard needs `lockf` or `flock`." : listed.error);
  if (failure !== undefined) {
    log(failure);
    return EXIT_SIMULATOR;
  }
  const probed = await exec(found.tool, [...found.flags, config.lockPath, "true"], 10_000);
  const locked = probed.code === LOCK_BUSY;
  const holder = locked ? ((await readHolder(config)).holder ?? null) : null;
  const booted = listed.devices.filter(isBooted).map(describe);
  process.stdout.write(`${JSON.stringify({ lock: locked ? "held" : "free", holder, booted })}\n`);
  return 0;
};

/**
 * The process to signal for a held lock: the run, or its command when the
 * run is gone. The start times confirm that the identifiers are not reused.
 */
const stopTarget = async (held) => {
  if (await isSameProcess(held.pid, held.started)) {
    return held.pid;
  }
  return (await isSameProcess(held.command?.pgid, held.command?.started))
    ? -held.command.pgid
    : undefined;
};

const stopHolder = async (held, log) => {
  const target = await stopTarget(held);
  if (target === undefined) {
    log("The lock is held, but the holder file names no live process. End that process by hand.");
    return EXIT_SIMULATOR;
  }
  log(`Stopping ${target > 0 ? `the run of pid ${target}` : `the command group ${-target}`}.`);
  if (await sendSignal(target, "SIGTERM")) {
    return 0;
  }
  log("The signal did not reach the process.");
  return EXIT_SIMULATOR;
};

/**
 * Ends the run of the holder. Without a holder, it shuts down each
 * simulator, which also stops one that a process outside the guard booted.
 */
const stopMode = async (config, log) => {
  const taken = await acquireLock(config, log);
  if (taken.lock === undefined) {
    if (taken.held !== undefined) {
      return stopHolder(taken.held, log);
    }
    log(taken.error);
    return EXIT_SIMULATOR;
  }
  await simctl(["shutdown", "all"]);
  const listed = await listDevices();
  releaseLock(config, taken);
  const left = listed.devices?.filter(isBooted) ?? [];
  if (listed.error !== undefined || left.length > 0) {
    log(listed.error ?? `Still booted: ${left.map(describe).join(", ")}.`);
    return EXIT_SIMULATOR;
  }
  log("All simulators are shut down.");
  return 0;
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
    return statusMode(config, log);
  }
  if (options.mode === "stop") {
    return stopMode(config, log);
  }
  return runMode(options, config, env, log);
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
