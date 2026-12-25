import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { EXIT_REFUSED, EXIT_SIMULATOR, EXIT_USAGE, parseArgs } from "./sim-run.mjs";

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), "sim-run.mjs");

const WATCH_40 = "AAAAAAAA-0000-0000-0000-000000000040";
const WATCH_49 = "AAAAAAAA-0000-0000-0000-000000000049";
const PHONE = "BBBBBBBB-0000-0000-0000-000000000001";

/**
 * The fake `xcrun` keeps the devices in `state.json` and appends each simctl
 * call to `calls.log`. A boot fails when another device is booted, so a test
 * that boots two devices at the same time cannot pass. A test reads the state
 * while the fake runs, so a save replaces the file in one step.
 */
const FAKE_XCRUN = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const dir = __dirname;
const [, , tool, verb, ...rest] = process.argv;
const statePath = join(dir, "state.json");
const state = JSON.parse(readFileSync(statePath, "utf8"));
const save = () => {
  const draft = statePath + "." + process.pid;
  writeFileSync(draft, JSON.stringify(state));
  renameSync(draft, statePath);
};
if (tool !== "simctl") process.exit(2);
if (verb !== "list") appendFileSync(join(dir, "calls.log"), [verb, ...rest].join(" ") + "\\n");
const find = (udid) => state.devices.find((device) => device.udid === udid);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
if (verb === "list") {
  if (existsSync(join(dir, "fail-list"))) { process.stderr.write("list failed"); process.exit(1); }
  process.stdout.write(JSON.stringify({ devices: { "runtime-1": state.devices } }));
} else if (verb === "boot") {
  if (state.failBoot) { process.stderr.write("boot failed"); process.exit(1); }
  if (state.devices.some((device) => device.state === "Booted")) {
    process.stderr.write("two devices booted"); process.exit(1);
  }
  find(rest[0]).state = "Booted"; save();
} else if (verb === "bootstatus") {
  pause(state.bootstatusDelay ?? 0);
} else if (verb === "shutdown") {
  if (state.failShutdown) { process.stderr.write("shutdown failed"); process.exit(1); }
  const targets = state.devices.filter((device) => rest[0] === "all" || device.udid === rest[0]);
  if (rest[0] !== "all" && targets.every((device) => device.state === "Shutdown")) {
    process.stderr.write("Unable to shutdown device in current state: Shutdown"); process.exit(149);
  }
  for (const device of targets) device.state = "Shutdown";
  save();
} else if (verb === "create") {
  const udid = "CCCCCCCC-0000-0000-0000-00000000000" + state.devices.length;
  state.devices.push({ udid, name: rest[0], state: "Shutdown", isAvailable: true });
  save(); pause(state.createDelay ?? 0); process.stdout.write(udid + "\\n");
} else if (verb === "delete") {
  if (state.failDelete) { process.stderr.write("delete failed"); process.exit(1); }
  state.devices = state.devices.filter((device) => device.udid !== rest[0]); save();
}
`;

const FAKE_SYSCTL = `#!/bin/sh
[ -n "$FAKE_SYSCTL_FAIL" ] && exit 1
case "$2" in
  kern.memorystatus_vm_pressure_level) echo "\${FAKE_PRESSURE:-1}" ;;
  kern.memorystatus_level) echo "\${FAKE_FREE:-60}" ;;
  vm.loadavg) echo "{ \${FAKE_LOAD:-1.00} 1.00 1.00 }" ;;
  hw.ncpu) echo 10 ;;
esac
`;

const FAKE_SIMSLIM = `#!/bin/sh
echo "simslim $*" >> "$(dirname "$0")/calls.log"
`;

const makeHost = (t, options = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "leveret-sim-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name, text) => {
    writeFileSync(join(dir, name), text);
    chmodSync(join(dir, name), 0o755);
  };
  write("xcrun", FAKE_XCRUN);
  write("sysctl", FAKE_SYSCTL);
  if (options.simslim === true) {
    write("simslim", FAKE_SIMSLIM);
  }
  const devices = [
    ...(options.devices ?? []),
    { udid: WATCH_40, name: "watch-40", state: "Shutdown", isAvailable: true },
    { udid: WATCH_49, name: "watch-49", state: "Shutdown", isAvailable: true },
    { udid: PHONE, name: "phone", state: "Shutdown", isAvailable: true },
  ];
  writeFileSync(join(dir, "state.json"), JSON.stringify({ devices, ...options.state }));
  writeFileSync(join(dir, "calls.log"), "");
  const host = {
    dir,
    holder: join(dir, "sim.lock.json"),
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      LEVERET_SIM_LOCK: join(dir, "sim.lock"),
      ...options.env,
    },
    calls: () => readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n").filter(Boolean),
    devices: () => JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).devices,
    booted: () => host.devices().filter((device) => device.state === "Booted"),
    setState: (change) => {
      const state = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
      change(state);
      writeFileSync(join(dir, "state.json"), JSON.stringify(state));
    },
  };
  return host;
};

const simRun = (host, args) =>
  spawnSync(process.execPath, [SCRIPT, ...args], { env: host.env, encoding: "utf8" });

const simRunAsync = (host, args) => {
  const child = spawn(process.execPath, [SCRIPT, ...args], { env: host.env });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const exit = new Promise((done) => {
    child.on("exit", (code) => done({ status: code, stderr }));
  });
  return { child, exit };
};

const waitFor = async (condition) => {
  for (let attempt = 0; attempt < 1200; attempt += 1) {
    if (condition()) {
      return;
    }
    await new Promise((done) => setTimeout(done, 25));
  }
  assert.fail("The condition did not become true in 30 s.");
};

test("parseArgs refuses a run without a simulator, without a command, and with two modes", () => {
  assert.match(parseArgs(["--", "true"]).error, /Name one simulator/);
  assert.match(parseArgs(["--device", "a"]).error, /Give a command/);
  assert.match(parseArgs(["--device", "a", "--hold", "5", "--", "true"]).error, /not the two/);
  assert.match(parseArgs(["--device", "a", "--device", "b", "--hold", "5"]).error, /one simulator/);
  assert.match(parseArgs(["--device"]).error, /needs a value/);
  assert.match(parseArgs(["--boot-all"]).error, /Unknown argument/);
  assert.deepEqual(parseArgs(["status"]), { mode: "status" });
  assert.equal(parseArgs(["--device", "a", "--", "xcodebuild", "--device"]).command.length, 2);
});

test("boots one simulator, runs the command with its UDID, and shuts it down", (t) => {
  const host = makeHost(t);
  const out = join(host.dir, "out.txt");
  const result = simRun(host, [
    "--device",
    "watch-40",
    "--",
    "sh",
    "-c",
    `echo "$LEVERET_SIM_UDID {udid} {name}" > ${out}`,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(out, "utf8").trim(), `${WATCH_40} ${WATCH_40} watch-40`);
  assert.deepEqual(host.calls(), [
    `boot ${WATCH_40}`,
    `bootstatus ${WATCH_40} -b`,
    `shutdown ${WATCH_40}`,
  ]);
  assert.equal(host.booted().length, 0);
  assert.equal(existsSync(host.holder), false);
});

test("runs two watch sizes one after the other, never two at the same time", (t) => {
  const host = makeHost(t);
  const result = simRun(host, ["--device", "watch-40", "--device", WATCH_49, "--", "true"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(host.calls(), [
    `boot ${WATCH_40}`,
    `bootstatus ${WATCH_40} -b`,
    `shutdown ${WATCH_40}`,
    `boot ${WATCH_49}`,
    `bootstatus ${WATCH_49} -b`,
    `shutdown ${WATCH_49}`,
  ]);
});

test("a failed command stops the serial run, shuts down, and keeps its exit code", (t) => {
  const host = makeHost(t);
  const result = simRun(host, [
    "--device",
    "watch-40",
    "--device",
    "watch-49",
    "--",
    "sh",
    "-c",
    "exit 3",
  ]);
  assert.equal(result.status, 3);
  assert.deepEqual(host.calls().at(-1), `shutdown ${WATCH_40}`);
  assert.equal(host.calls().includes(`boot ${WATCH_49}`), false);
  assert.equal(existsSync(host.holder), false);
});

test("a temporary simulator is deleted after the run, also when the command fails", (t) => {
  const host = makeHost(t);
  const result = simRun(host, ["--temp", "Apple Watch SE 3 (40mm)", "--", "false"]);
  assert.equal(result.status, 1);
  assert.equal(host.devices().length, 3);
  assert.match(
    host.calls()[0],
    /^create leveret-sim-tmp-\d+-[0-9a-f]{8} Apple Watch SE 3 \(40mm\)$/,
  );
  assert.match(host.calls().at(-1), /^delete CCCCCCCC/);
});

test("refuses to boot while another run holds the lock, and names the holder", async (t) => {
  const host = makeHost(t);
  const first = simRunAsync(host, ["--device", "phone", "--hold", "60"]);
  await waitFor(() => host.booted().length === 1);
  const result = simRun(host, ["--device", "watch-40", "--", "true"]);
  assert.equal(result.status, EXIT_REFUSED);
  assert.match(result.stderr, new RegExp(`Pid ${first.child.pid} holds .* with phone`));
  assert.equal(host.calls().filter((call) => call.startsWith("boot ")).length, 1);
  first.child.kill("SIGTERM");
  await first.exit;
});

test("after SIGKILL of a run, its command keeps the lock, and the next run cleans up", async (t) => {
  const host = makeHost(t);
  const marker = join(host.dir, "alive");
  const killed = simRunAsync(host, [
    "--temp",
    "Apple Watch SE 3 (40mm)",
    "--",
    "sh",
    "-c",
    `touch ${marker}; sleep 30; rm ${marker}`,
  ]);
  await waitFor(() => existsSync(marker));
  killed.child.kill("SIGKILL");
  await killed.exit;
  assert.equal(host.booted().length, 1);

  const early = simRun(host, ["--device", "watch-40", "--", "true"]);
  assert.equal(early.status, EXIT_REFUSED, early.stderr);
  assert.equal(host.calls().filter((call) => call.startsWith("boot ")).length, 1);

  const group = JSON.parse(readFileSync(host.holder, "utf8")).command.pgid;
  assert.equal(simRun(host, ["stop"]).status, 0);
  await waitFor(() => spawnSync("kill", ["-0", "--", `-${group}`]).status !== 0);
  assert.equal(existsSync(marker), true);

  const result = simRun(host, ["--device", "watch-40", "--", "true"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /ended without cleanup/);
  assert.equal(host.devices().length, 3);
  assert.equal(host.booted().length, 0);
  assert.equal(existsSync(host.holder), false);
});

test("refuses to boot when another simulator is already booted", (t) => {
  const host = makeHost(t);
  const state = JSON.parse(readFileSync(join(host.dir, "state.json"), "utf8"));
  state.devices.find((device) => device.udid === PHONE).state = "Booted";
  writeFileSync(join(host.dir, "state.json"), JSON.stringify(state));
  const result = simRun(host, ["--device", "watch-40", "--", "true"]);
  assert.equal(result.status, EXIT_REFUSED);
  assert.match(result.stderr, /Another simulator is booted: phone/);
  assert.deepEqual(host.calls(), []);
  assert.equal(existsSync(host.holder), false);
});

test("refuses to boot under memory pressure, low free memory, or high load", (t) => {
  for (const env of [{ FAKE_PRESSURE: "4" }, { FAKE_FREE: "9" }, { FAKE_LOAD: "31.50" }]) {
    const host = makeHost(t, { env });
    const result = simRun(host, ["--device", "watch-40", "--", "true"]);
    assert.equal(result.status, EXIT_REFUSED, JSON.stringify(env));
    assert.match(result.stderr, /too busy for a simulator/);
    assert.deepEqual(host.calls(), []);
  }
});

test("a failed boot is not tried again, and the simulator gets a shutdown", (t) => {
  const host = makeHost(t, { state: { failBoot: true } });
  const result = simRun(host, ["--device", "watch-40", "--", "true"]);
  assert.equal(result.status, EXIT_SIMULATOR);
  assert.deepEqual(host.calls(), [`boot ${WATCH_40}`, `shutdown ${WATCH_40}`]);
  assert.equal(existsSync(host.holder), false);
});

test("an unknown simulator name is a usage error without a boot", (t) => {
  const host = makeHost(t);
  assert.equal(simRun(host, ["--device", "watch-99", "--", "true"]).status, EXIT_USAGE);
  assert.deepEqual(host.calls(), []);
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  test(`${signal} stops the command, shuts down, deletes the temporary simulator, and frees the lock`, async (t) => {
    const host = makeHost(t);
    const run = simRunAsync(host, ["--temp", "Apple Watch SE 3 (40mm)", "--", "sleep", "60"]);
    await waitFor(() => host.booted().length === 1);
    const lock = JSON.parse(readFileSync(host.holder, "utf8"));
    assert.equal(lock.temporary, true);
    run.child.kill(signal);
    const result = await run.exit;
    assert.equal(result.status, signal === "SIGTERM" ? 143 : 130);
    assert.equal(host.devices().length, 3);
    assert.equal(host.booted().length, 0);
    assert.equal(existsSync(host.holder), false);
  });
}

test("of two runs that start together, one boots and the other is refused", async (t) => {
  const host = makeHost(t);
  const first = simRunAsync(host, ["--device", "watch-40", "--", "sleep", "60"]);
  const second = simRunAsync(host, ["--device", "watch-49", "--", "sleep", "60"]);
  await waitFor(() => host.booted().length === 1);
  const refused = await Promise.race([first.exit, second.exit]);
  assert.equal(refused.status, EXIT_REFUSED, refused.stderr);
  assert.equal(host.booted().length, 1);
  assert.equal(host.calls().filter((call) => call.startsWith("boot ")).length, 1);
  first.child.kill("SIGTERM");
  second.child.kill("SIGTERM");
  await Promise.all([first.exit, second.exit]);
  assert.equal(host.booted().length, 0);
  assert.equal(existsSync(host.holder), false);
});

test("--hold keeps the simulator for the given time, then shuts it down", (t) => {
  const host = makeHost(t);
  const result = simRun(host, ["--device", "phone", "--hold", "0.2"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(host.calls().at(-1), `shutdown ${PHONE}`);
});

test("stop ends the run of the lock holder, and shuts down all simulators without a holder", async (t) => {
  const host = makeHost(t);
  const run = simRunAsync(host, ["--device", "phone", "--hold", "60"]);
  await waitFor(() => host.booted().length === 1);
  assert.equal(JSON.parse(simRun(host, ["status"]).stdout).lock, "held");
  assert.equal(simRun(host, ["stop"]).status, 0);
  assert.equal((await run.exit).status, 143);
  assert.equal(host.booted().length, 0);

  const state = JSON.parse(readFileSync(join(host.dir, "state.json"), "utf8"));
  state.devices[0].state = "Booted";
  writeFileSync(join(host.dir, "state.json"), JSON.stringify(state));
  assert.equal(simRun(host, ["stop"]).status, 0);
  assert.equal(host.calls().at(-1), "shutdown all");
  assert.equal(host.booted().length, 0);
  assert.equal(existsSync(host.holder), false);
});

test("--slim applies the profile before the boot, and fails early without simslim", (t) => {
  const host = makeHost(t, { simslim: true });
  const result = simRun(host, ["--device", "watch-40", "--slim", "--", "true"]);
  assert.equal(result.status, 0, result.stderr);
  const calls = host.calls();
  const slim = calls.findIndex((call) =>
    call.startsWith(`simslim on ${WATCH_40} --no-boot --profile`),
  );
  assert.ok(slim !== -1 && slim < calls.indexOf(`boot ${WATCH_40}`), calls.join("\n"));

  const bare = makeHost(t, { env: { PATH: "" } });
  bare.env.PATH = `${bare.dir}:/usr/bin:/bin`;
  const refused = spawnSync(
    process.execPath,
    [SCRIPT, "--device", "watch-40", "--slim", "--", "true"],
    {
      env: bare.env,
      encoding: "utf8",
    },
  );
  assert.equal(refused.status, EXIT_USAGE);
  assert.match(refused.stderr, /needs simslim/);
  assert.deepEqual(bare.calls(), []);
});

test("of several runs that start after a killed run, one boots", async (t) => {
  const host = makeHost(t);
  writeFileSync(host.holder, JSON.stringify({ pid: 1, udid: WATCH_49 }));
  const runs = [0, 1, 2, 3, 4].map(() =>
    simRunAsync(host, ["--device", "watch-40", "--", "sleep", "60"]),
  );
  const settled = [];
  for (const run of runs) {
    void run.exit.then((result) => settled.push(result));
  }
  await waitFor(() => settled.length === 4);
  assert.deepEqual(
    settled.map((result) => result.status),
    [EXIT_REFUSED, EXIT_REFUSED, EXIT_REFUSED, EXIT_REFUSED],
    settled.map((result) => result.stderr).join("\n"),
  );
  await waitFor(() => host.booted().length === 1);
  assert.equal(host.calls().filter((call) => call.startsWith("boot ")).length, 1);
  for (const run of runs) {
    run.child.kill("SIGTERM");
  }
  await Promise.all(runs.map((run) => run.exit));
  assert.equal(host.booted().length, 0);
  assert.equal(existsSync(host.holder), false);
});

test("recovery deletes only a simulator with the temporary name of the killed run", (t) => {
  for (const holder of [
    { pid: 1, udid: PHONE, temporary: true },
    { pid: 1, udid: PHONE, temporary: true, tempName: "leveret-sim-tmp-1-0a1b2c3d" },
    { pid: 1, udid: PHONE, temporary: true, tempName: "phone" },
  ]) {
    const host = makeHost(t);
    host.setState((state) => {
      state.devices.find((device) => device.udid === PHONE).state = "Booted";
    });
    writeFileSync(host.holder, JSON.stringify(holder));
    const result = simRun(host, ["--device", "watch-40", "--", "true"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(host.devices().length, 3, JSON.stringify(holder));
    assert.equal(host.calls().includes(`delete ${PHONE}`), false);
    assert.equal(host.calls()[0], `shutdown ${PHONE}`);
  }
});

test("a killed run during the creation of a temporary simulator leaves no simulator", async (t) => {
  const host = makeHost(t, { state: { createDelay: 2000 } });
  const killed = simRunAsync(host, ["--temp", "Apple Watch SE 3 (40mm)", "--", "true"]);
  await waitFor(() => host.devices().length === 4);
  killed.child.kill("SIGKILL");
  await killed.exit;
  host.setState((state) => {
    state.createDelay = 0;
  });
  const result = simRun(host, ["--device", "watch-40", "--", "true"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(host.devices().length, 3);
});

test("a failed shutdown, delete or inventory gives a failure and keeps the holder file", (t) => {
  const cases = [
    { args: ["--device", "watch-40"], state: { failShutdown: true }, command: "true" },
    { args: ["--temp", "Apple Watch SE 3 (40mm)"], state: { failDelete: true }, command: "true" },
    { args: ["--device", "watch-40"], state: {}, command: "touch $FAKE_DIR/fail-list" },
  ];
  for (const { args, state, command } of cases) {
    const host = makeHost(t, { state });
    host.env.FAKE_DIR = host.dir;
    const result = simRun(host, [...args, "--", "sh", "-c", command]);
    assert.equal(result.status, EXIT_SIMULATOR, `${JSON.stringify(state)} ${result.stderr}`);
    assert.equal(typeof JSON.parse(readFileSync(host.holder, "utf8")).udid, "string");
  }
});

test("a failed cleanup after a killed run stops the new run before a boot", (t) => {
  const host = makeHost(t, { state: { failShutdown: true } });
  host.setState((state) => {
    state.devices.find((device) => device.udid === WATCH_49).state = "Booted";
  });
  writeFileSync(host.holder, JSON.stringify({ pid: 1, udid: WATCH_49 }));
  const result = simRun(host, ["--device", "watch-40", "--", "true"]);
  assert.equal(result.status, EXIT_SIMULATOR, result.stderr);
  assert.equal(
    host.calls().some((call) => call.startsWith("boot ")),
    false,
  );
  assert.equal(JSON.parse(readFileSync(host.holder, "utf8")).udid, WATCH_49);
});

test("SIGTERM during the boot wait ends the wait and starts no command", async (t) => {
  const host = makeHost(t, { state: { bootstatusDelay: 20_000 } });
  const marker = join(host.dir, "started");
  const run = simRunAsync(host, ["--device", "watch-40", "--", "touch", marker]);
  await waitFor(() => host.calls().some((call) => call.startsWith("bootstatus ")));
  const sent = process.hrtime.bigint();
  run.child.kill("SIGTERM");
  const result = await run.exit;
  assert.equal(result.status, 143, result.stderr);
  assert.ok(process.hrtime.bigint() - sent < 15_000_000_000n, "The run waited for the full boot.");
  assert.equal(existsSync(marker), false);
  assert.equal(host.booted().length, 0);
  assert.equal(existsSync(host.holder), false);
});

test("a failed probe refuses the boot, and a failed inventory fails status", (t) => {
  const blind = makeHost(t, { env: { FAKE_SYSCTL_FAIL: "1" } });
  const refused = simRun(blind, ["--device", "watch-40", "--", "true"]);
  assert.equal(refused.status, EXIT_REFUSED, refused.stderr);
  assert.match(refused.stderr, /Cannot read/);
  assert.deepEqual(blind.calls(), []);

  const host = makeHost(t);
  writeFileSync(join(host.dir, "fail-list"), "");
  assert.equal(simRun(host, ["status"]).status, EXIT_SIMULATOR);
});

test("stop fails when it cannot name a live process of the holder", async (t) => {
  const host = makeHost(t);
  const run = simRunAsync(host, ["--device", "phone", "--hold", "60"]);
  await waitFor(() => host.booted().length === 1);
  writeFileSync(host.holder, JSON.stringify({ pid: 999_999, started: "Mon Jan  1 00:00:00 2024" }));
  const result = simRun(host, ["stop"]);
  assert.equal(result.status, EXIT_SIMULATOR, result.stderr);
  assert.match(result.stderr, /names no live process/);
  run.child.kill("SIGTERM");
  await run.exit;
  assert.equal(host.booted().length, 0);
});

test("a simulator name with dollar signs reaches the command unchanged", (t) => {
  const priced = "DDDDDDDD-0000-0000-0000-000000000005";
  const host = makeHost(t, {
    devices: [{ udid: priced, name: "Price $$5 $&", state: "Shutdown", isAvailable: true }],
  });
  const out = join(host.dir, "out.txt");
  const result = simRun(host, [
    "--device",
    priced,
    "--",
    "sh",
    "-c",
    `printf %s "$1" > ${out}`,
    "sh",
    "{name}",
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(out, "utf8"), "Price $$5 $&");
});

test("the tests leave no directory behind", () => {
  const prefix = "leveret-sim-test-";
  const before = spawnSync("sh", ["-c", `ls -d ${join(tmpdir(), prefix)}* 2>/dev/null | wc -l`], {
    encoding: "utf8",
  });
  const inner = spawnSync(
    process.execPath,
    ["--test", "--test-name-pattern", "SIGTERM stops the command", fileURLToPath(import.meta.url)],
    { encoding: "utf8" },
  );
  assert.equal(inner.status, 0, inner.stdout);
  const after = spawnSync("sh", ["-c", `ls -d ${join(tmpdir(), prefix)}* 2>/dev/null | wc -l`], {
    encoding: "utf8",
  });
  assert.ok(Number(after.stdout) <= Number(before.stdout), `${before.stdout} then ${after.stdout}`);
});

test("refuses a lock directory that another user can write", (t) => {
  const host = makeHost(t);
  const open = join(host.dir, "open");
  mkdirSync(open);
  chmodSync(open, 0o777);
  host.env.LEVERET_SIM_LOCK = join(open, "sim.lock");
  writeFileSync(join(open, "sim.lock.json"), JSON.stringify({ pid: 1, udid: PHONE }));
  for (const args of [["--device", "watch-40", "--", "true"], ["stop"], ["status"]]) {
    const result = simRun(host, args);
    assert.equal(result.status, EXIT_SIMULATOR, `${args[0]} ${result.stderr}`);
    assert.match(result.stderr, /no other user can write/);
  }
  assert.deepEqual(host.calls(), []);
});

test("refuses a holder file that is a link or that another user can write", (t) => {
  for (const prepare of [
    (host) => {
      writeFileSync(join(host.dir, "elsewhere.json"), JSON.stringify({ pid: 1, udid: PHONE }));
      symlinkSync(join(host.dir, "elsewhere.json"), host.holder);
    },
    (host) => {
      writeFileSync(host.holder, JSON.stringify({ pid: 1, udid: PHONE }));
      chmodSync(host.holder, 0o666);
    },
  ]) {
    const host = makeHost(t);
    prepare(host);
    const result = simRun(host, ["--device", "watch-40", "--", "true"]);
    assert.equal(result.status, EXIT_SIMULATOR, result.stderr);
    assert.match(result.stderr, /holder file/);
    assert.deepEqual(host.calls(), []);
  }
});
