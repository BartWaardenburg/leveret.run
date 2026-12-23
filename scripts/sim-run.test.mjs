import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
 * that boots two devices at the same time cannot pass.
 */
const FAKE_XCRUN = `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const dir = __dirname;
const [, , tool, verb, ...rest] = process.argv;
const statePath = join(dir, "state.json");
const state = JSON.parse(readFileSync(statePath, "utf8"));
const save = () => writeFileSync(statePath, JSON.stringify(state));
if (tool !== "simctl") process.exit(2);
if (verb !== "list") appendFileSync(join(dir, "calls.log"), [verb, ...rest].join(" ") + "\\n");
const find = (udid) => state.devices.find((device) => device.udid === udid);
if (verb === "list") {
  process.stdout.write(JSON.stringify({ devices: { "runtime-1": state.devices } }));
} else if (verb === "boot") {
  if (state.failBoot) { process.stderr.write("boot failed"); process.exit(1); }
  if (state.devices.some((device) => device.state === "Booted")) {
    process.stderr.write("two devices booted"); process.exit(1);
  }
  find(rest[0]).state = "Booted"; save();
} else if (verb === "shutdown") {
  for (const device of state.devices) {
    if (rest[0] === "all" || device.udid === rest[0]) device.state = "Shutdown";
  }
  save();
} else if (verb === "create") {
  const udid = "CCCCCCCC-0000-0000-0000-00000000000" + state.devices.length;
  state.devices.push({ udid, name: rest[0], state: "Shutdown", isAvailable: true });
  save(); process.stdout.write(udid + "\\n");
} else if (verb === "delete") {
  state.devices = state.devices.filter((device) => device.udid !== rest[0]); save();
}
`;

const FAKE_SYSCTL = `#!/bin/sh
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

const makeHost = (options = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "leveret-sim-test-"));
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
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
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

test("boots one simulator, runs the command with its UDID, and shuts it down", () => {
  const host = makeHost();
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
  host.cleanup();
});

test("runs two watch sizes one after the other, never two at the same time", () => {
  const host = makeHost();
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
  host.cleanup();
});

test("a failed command stops the serial run, shuts down, and keeps its exit code", () => {
  const host = makeHost();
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
  host.cleanup();
});

test("a temporary simulator is deleted after the run, also when the command fails", () => {
  const host = makeHost();
  const result = simRun(host, ["--temp", "Apple Watch SE 3 (40mm)", "--", "false"]);
  assert.equal(result.status, 1);
  assert.equal(host.devices().length, 3);
  assert.match(host.calls()[0], /^create leveret-tmp-\d+ Apple Watch SE 3 \(40mm\)$/);
  assert.match(host.calls().at(-1), /^delete CCCCCCCC/);
  host.cleanup();
});

test("refuses to boot while another run holds the lock, and names the holder", async () => {
  const host = makeHost();
  const first = simRunAsync(host, ["--device", "phone", "--hold", "60"]);
  await waitFor(() => host.booted().length === 1);
  const result = simRun(host, ["--device", "watch-40", "--", "true"]);
  assert.equal(result.status, EXIT_REFUSED);
  assert.match(result.stderr, new RegExp(`Pid ${first.child.pid} holds .* with phone`));
  assert.equal(host.calls().filter((call) => call.startsWith("boot ")).length, 1);
  first.child.kill("SIGTERM");
  await first.exit;
  host.cleanup();
});

test("a run after SIGKILL shuts down and deletes the simulator that the killed run left booted", async () => {
  const host = makeHost();
  const killed = simRunAsync(host, ["--temp", "Apple Watch SE 3 (40mm)", "--", "sleep", "3"]);
  await waitFor(() => host.booted().length === 1);
  killed.child.kill("SIGKILL");
  await killed.exit;
  assert.equal(host.booted().length, 1);
  assert.equal(existsSync(host.holder), true);

  const result = simRun(host, ["--device", "watch-40", "--", "true"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /ended without cleanup/);
  assert.equal(host.devices().length, 3);
  assert.equal(host.booted().length, 0);
  assert.equal(existsSync(host.holder), false);
  host.cleanup();
});

test("refuses to boot when another simulator is already booted", () => {
  const host = makeHost();
  const state = JSON.parse(readFileSync(join(host.dir, "state.json"), "utf8"));
  state.devices.find((device) => device.udid === PHONE).state = "Booted";
  writeFileSync(join(host.dir, "state.json"), JSON.stringify(state));
  const result = simRun(host, ["--device", "watch-40", "--", "true"]);
  assert.equal(result.status, EXIT_REFUSED);
  assert.match(result.stderr, /Another simulator is booted: phone/);
  assert.deepEqual(host.calls(), []);
  assert.equal(existsSync(host.holder), false);
  host.cleanup();
});

test("refuses to boot under memory pressure, low free memory, or high load", () => {
  for (const env of [{ FAKE_PRESSURE: "4" }, { FAKE_FREE: "9" }, { FAKE_LOAD: "31.50" }]) {
    const host = makeHost({ env });
    const result = simRun(host, ["--device", "watch-40", "--", "true"]);
    assert.equal(result.status, EXIT_REFUSED, JSON.stringify(env));
    assert.match(result.stderr, /too busy for a simulator/);
    assert.deepEqual(host.calls(), []);
    host.cleanup();
  }
});

test("a failed boot is not tried again, and the simulator gets a shutdown", () => {
  const host = makeHost({ state: { failBoot: true } });
  const result = simRun(host, ["--device", "watch-40", "--", "true"]);
  assert.equal(result.status, EXIT_SIMULATOR);
  assert.deepEqual(host.calls(), [`boot ${WATCH_40}`, `shutdown ${WATCH_40}`]);
  assert.equal(existsSync(host.holder), false);
  host.cleanup();
});

test("an unknown simulator name is a usage error without a boot", () => {
  const host = makeHost();
  assert.equal(simRun(host, ["--device", "watch-99", "--", "true"]).status, EXIT_USAGE);
  assert.deepEqual(host.calls(), []);
  host.cleanup();
});

for (const signal of ["SIGTERM", "SIGINT"]) {
  test(`${signal} stops the command, shuts down, deletes the temporary simulator, and frees the lock`, async () => {
    const host = makeHost();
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

test("of two runs that start together, one boots and the other is refused", async () => {
  const host = makeHost();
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
  host.cleanup();
});

test("--hold keeps the simulator for the given time, then shuts it down", () => {
  const host = makeHost();
  const result = simRun(host, ["--device", "phone", "--hold", "0.2"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(host.calls().at(-1), `shutdown ${PHONE}`);
  host.cleanup();
});

test("stop ends the run of the lock holder, and shuts down all simulators without a holder", async () => {
  const host = makeHost();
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
  host.cleanup();
});

test("--slim applies the profile before the boot, and fails early without simslim", () => {
  const host = makeHost({ simslim: true });
  const result = simRun(host, ["--device", "watch-40", "--slim", "--", "true"]);
  assert.equal(result.status, 0, result.stderr);
  const calls = host.calls();
  const slim = calls.findIndex((call) =>
    call.startsWith(`simslim on ${WATCH_40} --no-boot --profile`),
  );
  assert.ok(slim !== -1 && slim < calls.indexOf(`boot ${WATCH_40}`), calls.join("\n"));
  host.cleanup();

  const bare = makeHost({ env: { PATH: "" } });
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
  bare.cleanup();
});

test("of several runs that start after a killed run, one boots", async () => {
  const host = makeHost();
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
  host.cleanup();
});
