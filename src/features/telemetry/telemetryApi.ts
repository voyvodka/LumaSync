import { DEVICE_COMMANDS } from "@/shared/contracts/device";
import {
  TELEMETRY_QUEUE_HEALTH,
  type CaptureFpsSample,
  type FullTelemetrySnapshot,
  type HueTelemetrySnapshot,
  type RuntimeTelemetryHistory,
  type RuntimeTelemetrySnapshot,
} from "@/shared/contracts/telemetry";
import { invokeCommand, type CommandInvoker } from "@/shared/ipcApi";
import { mapRuntimeHealth } from "./runtimeHealthShape";

interface RuntimeTelemetrySnapshotDto {
  captureFps: number;
  sendFps: number;
  queueHealth: string;
  frameLatencyMs: number;
  linkConstrained: boolean;
  linkMaxFps: number;
  lastCaptureErrorCode: string | null;
  lastCaptureErrorAtSecs: number | null;
  captureTargetFps: number;
  /** Absent from a build before output failures were reported. */
  lastOutputErrorCode?: string | null;
  lastOutputErrorAtSecs?: number | null;
  workerStopped?: boolean;
}

interface HueTelemetrySnapshotDto {
  state: string;
  uptimeSecs: number | null;
  packetRate: number;
  lastErrorCode: string | null;
  lastErrorAtSecs: number | null;
  totalReconnects: number;
  successfulReconnects: number;
  failedReconnects: number;
  dtlsActive: boolean;
  dtlsCipher: string | null;
  dtlsConnectedAtSecs: number | null;
}

interface FullTelemetrySnapshotDto {
  usb: RuntimeTelemetrySnapshotDto;
  hue: HueTelemetrySnapshotDto | null;
  health: Parameters<typeof mapRuntimeHealth>[0];
}

function normalizeFps(value: unknown): number {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return 0;
  }

  return Math.max(0, value);
}

function normalizeQueueHealth(value: unknown): RuntimeTelemetrySnapshot["queueHealth"] {
  if (value === TELEMETRY_QUEUE_HEALTH.WARNING || value === TELEMETRY_QUEUE_HEALTH.CRITICAL) {
    return value;
  }

  return TELEMETRY_QUEUE_HEALTH.HEALTHY;
}

function normalizeLatencyMs(value: unknown): number {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return 0;
  }
  return Math.max(0, value);
}

/** Normalize the raw USB telemetry DTO into the domain shape, clamping negative/NaN readings to 0. */
export function mapRuntimeTelemetrySnapshot(dto: RuntimeTelemetrySnapshotDto): RuntimeTelemetrySnapshot {
  return {
    captureFps: normalizeFps(dto.captureFps),
    sendFps: normalizeFps(dto.sendFps),
    queueHealth: normalizeQueueHealth(dto.queueHealth),
    frameLatencyMs: normalizeLatencyMs(dto.frameLatencyMs),
    // normalizeFps floors a garbled or negative reading at 0, which is exactly
    // LINK_MAX_FPS_ABSENT — so an unreadable budget renders as "—" rather than
    // claiming a measurement no serial link produced.
    linkConstrained: dto.linkConstrained === true,
    linkMaxFps: normalizeFps(dto.linkMaxFps),
    lastCaptureErrorCode:
      typeof dto.lastCaptureErrorCode === "string" && dto.lastCaptureErrorCode.length > 0
        ? dto.lastCaptureErrorCode
        : null,
    // An unreadable age must not read as "0 s ago" — that would claim an
    // ongoing outage the backend never reported.
    lastCaptureErrorAtSecs:
      typeof dto.lastCaptureErrorAtSecs === "number" && !Number.isNaN(dto.lastCaptureErrorAtSecs)
        ? Math.max(0, dto.lastCaptureErrorAtSecs)
        : null,
    // Floors at CAPTURE_TARGET_FPS_ABSENT, like the link budget.
    captureTargetFps: normalizeFps(dto.captureTargetFps),
    lastOutputErrorCode:
      typeof dto.lastOutputErrorCode === "string" && dto.lastOutputErrorCode.length > 0
        ? dto.lastOutputErrorCode
        : null,
    lastOutputErrorAtSecs:
      typeof dto.lastOutputErrorAtSecs === "number" && !Number.isNaN(dto.lastOutputErrorAtSecs)
        ? Math.max(0, dto.lastOutputErrorAtSecs)
        : null,
    workerStopped: dto.workerStopped === true,
  };
}

function mapHueTelemetrySnapshot(dto: HueTelemetrySnapshotDto): HueTelemetrySnapshot {
  return {
    state: dto.state,
    uptimeSecs: dto.uptimeSecs,
    packetRate: typeof dto.packetRate === "number" ? Math.max(0, dto.packetRate) : 0,
    lastErrorCode: dto.lastErrorCode,
    lastErrorAtSecs: dto.lastErrorAtSecs,
    totalReconnects: dto.totalReconnects ?? 0,
    successfulReconnects: dto.successfulReconnects ?? 0,
    failedReconnects: dto.failedReconnects ?? 0,
    dtlsActive: dto.dtlsActive ?? false,
    dtlsCipher: dto.dtlsCipher,
    dtlsConnectedAtSecs: dto.dtlsConnectedAtSecs,
  };
}

export function mapFullTelemetrySnapshot(dto: FullTelemetrySnapshotDto): FullTelemetrySnapshot {
  return {
    usb: mapRuntimeTelemetrySnapshot(dto.usb),
    hue: dto.hue ? mapHueTelemetrySnapshot(dto.hue) : null,
    health: mapRuntimeHealth(dto.health),
  };
}

/** Fetch the current runtime telemetry — USB capture/send FPS plus Hue stream stats when active. */
export async function getFullTelemetrySnapshot(
  invoker: CommandInvoker = invokeCommand,
): Promise<FullTelemetrySnapshot> {
  const snapshot: FullTelemetrySnapshotDto = await invoker(DEVICE_COMMANDS.GET_RUNTIME_TELEMETRY);
  return mapFullTelemetrySnapshot(snapshot);
}

function isSample(value: unknown): value is CaptureFpsSample {
  if (typeof value !== "object" || value === null) return false;
  const { epochMs, fps, targetFps } = value as Record<string, unknown>;
  return [epochMs, fps, targetFps].every((n) => typeof n === "number" && Number.isFinite(n));
}

/** Up to five minutes of capture rate, oldest first. A malformed sample is dropped rather than drawn. */
export async function getRuntimeTelemetryHistory(
  invoker: CommandInvoker = invokeCommand,
): Promise<RuntimeTelemetryHistory> {
  const history: RuntimeTelemetryHistory = await invoker(DEVICE_COMMANDS.GET_RUNTIME_TELEMETRY_HISTORY);
  const samples = Array.isArray(history?.samples) ? history.samples.filter(isSample) : [];
  return { samples: samples.map((s) => ({ ...s, fps: Math.max(0, s.fps) })) };
}
