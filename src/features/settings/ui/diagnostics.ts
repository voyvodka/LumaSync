import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import type { Light } from "@/features/lights/model/lights";
import { isNotDriven } from "@/features/lights/model/lightState";
import { readTape, saidLeds } from "@/features/strips/model/stripTape";
import type { LightingModeKind } from "@/shared/contracts/mode";
import type { StripTape } from "@/shared/contracts/strips";
import type { LocalSink } from "@/features/device/localSink";
import type { WledUdpSinkConfig } from "@/shared/contracts/device";
import type { OsName } from "./helpLinks";

export interface DiagnosticsInput {
  appName: string;
  appVersion: string;
  os: OsName | null;
  channel: string;
  mode: LightingModeKind;
  lights: readonly Pick<Light, "kind" | "brand" | "on" | "state" | "reason">[];
  localSink: LocalSink | null;
  /** How that WLED device is sent to, as saved. */
  wled?: Pick<WledUdpSinkConfig, "protocol" | "port">;
  calibration: LedCalibrationConfig | undefined;
  /** Of the same strip, as saved. */
  tape?: StripTape | null;
  hue: { configured: boolean; reachable: boolean; streaming: boolean; reconnecting: boolean };
  uiZoom: number;
  motion: string;
  language: string;
}

/**
 * What a bug report needs about this install, as plain text to paste. English, like the issue
 * template it goes into. Nothing that points at the user's network or accounts: no addresses, no
 * bridge or device ids, no keys — a serial port's name and the USB product string are kept, since
 * they say which adapter it is and nothing about where.
 */
export function buildDiagnostics(input: DiagnosticsInput): string {
  const { calibration: layout, hue, localSink: sink } = input;
  const local = !sink
    ? "none"
    : sink.transport === "serial"
      ? `USB strip on ${sink.id}${sink.product ? ` (${sink.product})` : ""}`
      : `WLED panel${input.wled ? `, ${input.wled.protocol.toUpperCase()} to port ${input.wled.port}` : ""}`;
  const counts = layout?.counts;
  const tape = readTape(input.tape);
  const own = [
    `${saidLeds(layout?.totalLeds ?? 0, tape)} LEDs`,
    ...(tape.ledsPerMeter ? [`${tape.ledsPerMeter} per metre`] : []),
    ...(tape.rows ? [`to and fro in ${tape.rows} rows`] : tape.laps ? ["twice round"] : []),
  ].join(", ");
  const leds = !layout
    ? "not set up"
    : `${layout.totalLeds} LEDs${counts ? ` (top ${counts.top}, right ${counts.right}, bottom ${counts.bottom}, left ${counts.left})` : ""}${tape.leds || tape.ledsPerMeter ? ` · strip: ${own}` : ""}`;
  const hueState = !hue.configured
    ? "not set up"
    : [hue.reachable ? "reachable" : "unreachable", hue.reconnecting ? "reconnecting" : hue.streaming ? "streaming" : "idle"].join(", ");
  // By kind or brand: a name is the user's own words.
  const lights = input.lights
    .map((light) =>
      isNotDriven(light) ? `${light.brand ?? "unknown brand"} ${light.reason}` : `${light.kind === "brand" ? light.brand : light.kind} ${light.on ? light.state : "off"}`,
    )
    .join(", ");
  return [
    `${input.appName} ${input.appVersion}${input.os ? ` · ${input.os}` : ""}`,
    `Update channel: ${input.channel}`,
    `Mode: ${input.mode} · lights: ${lights || "none"}`,
    `Local output: ${local}`,
    `LED layout: ${leds}`,
    `Hue: ${hueState}`,
    `Interface: ${input.uiZoom}% · motion: ${input.motion} · language: ${input.language}`,
  ].join("\n");
}
