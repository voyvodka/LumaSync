// @vitest-environment node
import dgram from "node:dgram";
import { describe, expect, it } from "vitest";

import { ownAddresses, startFakeWled } from "../lib/fakeWled.mjs";
import { summary, treeOf, usage } from "../lib/processTree.mjs";

const one = (pid, parent, more = {}) => ({
  pid, parent, name: "page.exe", kind: "", born: 10, cpu: 1, gpu: null, switches: 100, privateMb: 5, handles: 7, at: 0, switchesAt: 0, ...more,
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
      one(1, 0, { name: "app.exe", cpu: 1.5, switches: 300, at: 10, switchesAt: 20, privateMb: 8 }),
      one(2, 1, { gpu: 3, at: 10, switchesAt: 20 }),
      // Another process that was given the number of one that ended.
      one(3, 1, { born: 12, cpu: 9, at: 10, switchesAt: 20 }),
    ];
    const { program, page } = summary(usage(before, after), "app.exe");
    expect(program).toEqual({ processes: 1, cpuPercentOfOneCore: 5, gpuPercent: null, switchesPerSecond: 10, privateMb: 8, handles: 7 });
    expect(page).toMatchObject({ processes: 2, cpuPercentOfOneCore: 0, gpuPercent: 10, privateMb: 10 });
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
      app.send(Buffer.from([1, 2, 3]), strip.ddpPort, "127.0.0.1");
      await expect.poll(() => strip.packets(), { timeout: 9_000 }).toBe(1);
      app.close();
    } finally {
      await strip.stop();
    }
  });
});
