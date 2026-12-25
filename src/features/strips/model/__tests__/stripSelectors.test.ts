import { describe, expect, it } from "vitest";

import type { LegacyStripSource } from "../legacyStrips";
import {
  primaryStripOf,
  savedSerialPort,
  savedWledSink,
  serialBaudOf,
  stripsOf,
  whiteToneOf,
  type StripSource,
} from "../stripSelectors";
import type { StripHardware } from "@/shared/contracts/strips";
import fixture from "./fixtures/legacyStrips.parity.json";
import hardwareFixture from "./fixtures/stripHardware.parity.json";

const cases = fixture.cases as unknown as {
  name: string;
  state: LegacyStripSource;
}[];

describe("selectors", () => {
  const both =
    cases.find((c) => c.name.startsWith("a port and a WLED device"))?.state ??
    {};

  it("takes the first enabled strip as the primary one", () => {
    expect(primaryStripOf(both)?.transport).toEqual({
      kind: "serial",
      portName: "COM3",
    });
    expect(primaryStripOf({ ledStrips: [] })).toBeUndefined();
    const off = { transport: null, hardware: {}, enabled: false };
    expect(primaryStripOf({ ledStrips: [{ ...off, id: "a" }, { ...off, id: "b" }] })?.id).toBe("a");
    expect(primaryStripOf({ ledStrips: [{ ...off, id: "a" }, { ...off, id: "b", enabled: true }] })?.id).toBe("b");
  });

  it("finds each saved transport whether or not its strip is the primary one", () => {
    expect(savedSerialPort(both)).toBe("COM3");
    expect(savedWledSink(both)?.ip).toBe("10.0.0.5");
    expect(savedSerialPort({})).toBeUndefined();
    expect(savedWledSink({})).toBeUndefined();
  });
});

describe("stripsOf", () => {
  // Mirrors `strips_of` in Rust: the stored list wins; absent or null reads the frozen keys.
  it("reads the stored list over the legacy keys, and the legacy keys when there is none", () => {
    const legacy = { lastSuccessfulPort: "COM3" } as unknown as StripSource;
    expect(stripsOf({ ...legacy, ledStrips: [] })).toEqual([]);
    expect(stripsOf({ ...legacy, ledStrips: null as never })[0]?.transport).toEqual({ kind: "serial", portName: "COM3" });
    expect(stripsOf(legacy)[0]?.transport).toEqual({ kind: "serial", portName: "COM3" });
  });
});

describe("a strip's speed and white tone", () => {
  // The same file is read by `a_strips_speed_and_white_tone_read_as_the_frontend_reads_them` in shell_state.rs.
  it.each(hardwareFixture.cases)("reads as Rust reads it: $name", ({ hardware, serialBaud, whiteTone }) => {
    expect(serialBaudOf(hardware as StripHardware)).toBe(serialBaud);
    expect(whiteToneOf(hardware as StripHardware)).toBe(whiteTone);
  });
});
