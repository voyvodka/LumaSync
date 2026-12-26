import { describe, expect, it } from "vitest";

import { buildDiagnostics, type DiagnosticsInput } from "../diagnostics";

const BASE: DiagnosticsInput = {
  appName: "LumaSync",
  appVersion: "1.5.5",
  os: "macOS",
  channel: "stable",
  mode: "ambilight",
  lights: [
    { kind: "usb", brand: "lumasync", on: true, state: "lit", reason: null },
    { kind: "usb", brand: "adalight", on: false, state: "off", reason: null },
    { kind: "hue", brand: "hue", on: true, state: "silent", reason: null },
  ],
  localSink: { transport: "serial", id: "/dev/cu.usbserial-1420", product: "CH340" },
  calibration: {
    counts: { top: 60, right: 22, bottom: 60, left: 22 },
    bottomMissing: 0,
    cornerOwnership: "horizontal",
    visualPreset: "vivid",
    startAnchor: "top-start",
    direction: "cw",
    totalLeds: 164,
  },
  hue: { configured: true, reachable: true, streaming: true, reconnecting: false },
  uiZoom: 110,
  motion: "system",
  language: "tr",
};

describe("buildDiagnostics", () => {
  it("says what a bug report needs, one line each", () => {
    expect(buildDiagnostics(BASE)).toBe(
      [
        "LumaSync 1.5.5 · macOS",
        "Update channel: stable",
        "Mode: ambilight · lights: usb lit, usb off, hue silent",
        "Local output: USB strip on /dev/cu.usbserial-1420 (CH340)",
        "LED layout: 164 LEDs (top 60, right 22, bottom 60, left 22)",
        "Hue: reachable, streaming",
        "Interface: 110% · motion: system · language: tr",
      ].join("\n"),
    );
  });

  // "brand off" sent whoever read it looking for a switch there is none of.
  it("says which brand a light it does not drive is, and why", () => {
    const { lights } = BASE;
    const brand = { kind: "brand", on: false, state: "blocked" } as const;
    const text = buildDiagnostics({
      ...BASE,
      lights: [lights[0]!, { ...brand, brand: "govee", reason: "notOffered" }, { ...brand, brand: null, reason: "newerVersion" }],
    });
    expect(text).toContain("lights: usb lit, govee notOffered, unknown brand newerVersion\n");
  });

  it("says how many LEDs the strip has where some are left over, and how close they are where that is known", () => {
    const line = (tape: DiagnosticsInput["tape"]) => buildDiagnostics({ ...BASE, tape }).split("\n")[4];
    const edges = "LED layout: 164 LEDs (top 60, right 22, bottom 60, left 22)";
    expect(line({ leds: 240, ledsPerMeter: 60 })).toBe(`${edges} · strip: 240 LEDs, 60 per metre`);
    expect(line({ leds: 240 })).toBe(`${edges} · strip: 240 LEDs`);
    expect(line({ ledsPerMeter: 60 })).toBe(`${edges} · strip: 164 LEDs, 60 per metre`);
    expect([line({}), line(null)]).toEqual([edges, edges]);
  });

  // A WLED panel's only identity is its LAN address; it has no place in a public issue.
  it("never includes a network address", () => {
    const text = buildDiagnostics({ ...BASE, localSink: { transport: "wled", id: "192.168.1.40" } });

    expect(text).toContain("Local output: WLED panel\n");
    const sent = buildDiagnostics({ ...BASE, localSink: { transport: "wled", id: "192.168.1.40" }, wled: { protocol: "ddp", port: 4048 } });
    expect(sent).toContain("Local output: WLED panel, DDP to port 4048\n");
    expect(sent).not.toContain("192.168");
    expect(text).not.toContain("192.168");
  });

  it("says what is missing rather than leaving a blank", () => {
    const text = buildDiagnostics({
      ...BASE,
      os: null,
      lights: [],
      localSink: null,
      calibration: undefined,
      hue: { configured: false, reachable: false, streaming: false, reconnecting: false },
    });

    expect(text).toContain("LumaSync 1.5.5\n");
    expect(text).toContain("lights: none");
    expect(text).toContain("Local output: none");
    expect(text).toContain("LED layout: not set up");
    expect(text).toContain("Hue: not set up");
  });
});
