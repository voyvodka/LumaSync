// @vitest-environment node
import dgram from "node:dgram";
import { describe, expect, it } from "vitest";

import { holdDisplay } from "../lib/display.mjs";
import { longestStill, ownAddresses, startFakeWled } from "../lib/fakeWled.mjs";
import { noiseOf, table } from "../lib/loadTable.mjs";
import { othersShare } from "../lib/machine.mjs";
import { summary, treeOf, usage } from "../lib/processTree.mjs";

const one = (pid, parent, more = {}) => ({
  pid, parent, name: "page.exe", kind: "", born: 10, cpu: 1, gpu: null, switches: { a: 100 }, privateMb: 5, handles: 7, at: 0, switchesAt: 0, ...more,
});

describe("the process tree", () => {
  it("holds everything the program started and nothing else", () => {
    const all = [one(1, 0), one(4, 3), one(3, 2), one(2, 1), one(9, 1, { born: 5 })];
    // 9 is older than 1: its parent had that number before.
    expect(treeOf(all, 1).map(({ pid }) => pid)).toEqual([1, 2, 3, 4]);
    expect(treeOf(all, 77)).toEqual([]);
  });

  it("counts what was used between two readings, and memory as it is", () => {
    const before = [one(1, 0, { name: "app.exe" }), one(2, 1, { gpu: 2 }), one(3, 1)];
    const after = [
      one(1, 0, { name: "app.exe", cpu: 1.5, switches: { a: 300 }, at: 10, switchesAt: 20, privateMb: 8 }),
      one(2, 1, { gpu: 3, at: 10, switchesAt: 20 }),
      // Another process that was given the number of one that ended.
      one(3, 1, { born: 12, cpu: 9, at: 10, switchesAt: 20 }),
    ];
    const { program, page } = summary(usage(before, after), "app.exe");
    expect(program).toEqual({ processes: 1, cpuPercentOfOneCore: 5, gpuPercent: null, switchesPerSecond: 10, threadsEnded: 0, privateMb: 8, handles: 7 });
    expect(page).toMatchObject({ processes: 2, cpuPercentOfOneCore: 0, gpuPercent: 10, privateMb: 10 });
  });

  it("counts a thread for as long as it was there, and says when one ended", () => {
    const before = [one(1, 0, { switches: { stays: 100, ends: 12_000 } })];
    const after = [one(1, 0, { switches: { stays: 160, begins: 40 }, at: 10, switchesAt: 10 })];
    expect(usage(before, after)[0]).toMatchObject({ switchesPerSecond: 10, threadsEnded: 1 });
  });
});

describe("a computer that others use too", () => {
  const spent = (busy, idle) => ({ processors: 10, busy, idle });

  it("counts what neither the app nor the script used", () => {
    // Ten seconds of ten processors, 30 of them busy, 20 for us.
    expect(othersShare(spent(100, 900), spent(130, 970), { cpu: 20, seconds: 10 })).toBeCloseTo(0.1);
    // Our own readings lie a little further apart than the machine's.
    expect(othersShare(spent(100, 900), spent(130, 970), { cpu: 40, seconds: 20 })).toBeCloseTo(0.1);
    expect(othersShare(spent(100, 900), spent(110, 990), { cpu: 12, seconds: 10 })).toBe(0);
  });

  it("gives no verdict past a tenth", () => {
    const part = { processes: 1, cpuPercentOfOneCore: 1, gpuPercent: null, switchesPerSecond: 20, threadsEnded: 0, privateMb: 5, handles: 7 };
    const row = { name: "solid", packetsPerSecond: 2, program: part, page: { ...part, threadsEnded: 2 } };
    expect(noiseOf({ ...row, othersShare: 0.05 })).toBeNull();
    expect(table([{ ...row, othersShare: 0.05 }])).not.toContain("NOISY");
    const busy = { ...row, othersShare: 0.37 };
    expect(noiseOf(busy)).toBe("other processes used 37 % of the processors");
    expect(table([busy])).toContain("NOISY: other processes used 37 % of the processors");
    // More than this many: what an ended thread did is not known.
    expect(table([busy])).toMatch(/page.* 20\+/);
    expect(table([{ name: "solid", failed: "waited" }])).toContain("not measured: waited");
  });
});

describe("a picture that has to move", () => {
  // The system says whether it holds; how long PowerShell takes to ask is the machine's.
  it.runIf(process.platform === "win32")("has its display kept on until it is let go", { timeout: 120_000 }, async () => {
    const display = await holdDisplay();
    expect(display.holds()).toBe(true);
    await display.release();
    expect(display.holds()).toBe(false);
  });

  it("is seen to stand still from the last change to the next, and to the end", () => {
    expect(longestStill([5, 12, 14], 10, 20)).toBe(6);
    expect(longestStill([5, 12, 19], 10, 20)).toBe(7);
    expect(longestStill([], 10, 20)).toBe(10);
  });
});

describe("the strip that is not there", () => {
  it("is offered only at an address of this computer the app accepts", () => {
    const at = (address, internal = false, family = "IPv4") => ({ address, internal, family });
    expect(ownAddresses({ lo: [at("127.0.0.1", true)], lan: [at("fe80::1", false, "IPv6"), at("192.0.2.7")], none: [at("169.254.3.4")] })).toEqual(["192.0.2.7"]);
  });

  it("answers as WLED does and counts what it is sent", async () => {
    const strip = await startFakeWled(164, { httpPort: 0, ddpPort: 0, address: "127.0.0.1" });
    try {
      const info = await (await fetch(`http://127.0.0.1:${strip.httpPort}/json/info`)).json();
      expect(info.leds.count).toBe(164);
      const app = dgram.createSocket("udp4");
      const send = async (number, colour) => {
        app.send(Buffer.from([0x41, number, 0, 1, 0, 0, 0, 0, 0, 3, colour, 0, 0]), strip.ddpPort, "127.0.0.1");
        await expect.poll(() => strip.packets(), { timeout: 9_000 }).toBe(number);
      };
      await send(1, 9);
      // The same light under the next number.
      await send(2, 9);
      expect(strip.changes()).toHaveLength(1);
      await send(3, 10);
      expect(strip.changes()).toHaveLength(2);
      app.close();
    } finally {
      await strip.stop();
    }
  });
});
