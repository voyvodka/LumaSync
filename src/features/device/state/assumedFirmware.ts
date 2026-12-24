import { createStore, useStoreSelector } from "@/shared/lib/store";

/**
 * Ports whose new strip was started on Adalight because the controller named no firmware, until the
 * strip lights or the user picks one. For the session: after a restart the row alone says it.
 */
const assumed = createStore<ReadonlySet<string>>(new Set());

export function markFirmwareAssumed(portName: string, on: boolean): void {
  const current = assumed.get();
  if (current.has(portName) === on) return;
  const next = new Set(current);
  if (on) next.add(portName);
  else next.delete(portName);
  assumed.set(next);
}

export function firmwareAssumed(portName: string): boolean {
  return assumed.get().has(portName);
}

export function useFirmwareAssumed(portName: string): boolean {
  return useStoreSelector(assumed, (ports) => ports.has(portName));
}
