import { memo } from "react";

import { syncStripLedCount } from "@/features/device/model/usbStripRoster";
import type { LedSetupTarget } from "@/features/device/ui/DevicesPage";
import { useLeaveGuardRegistrar } from "@/features/shell/navigationStore";
import { preloadableComponent } from "@/shared/lib/preloadableComponent";
import { normalizeLedCalibrationConfig } from "../model/contracts";
import { readLedSetupSource } from "../state/ledSetupSource";

// Split out: it outweighs the rest of the shell, so the compact window never parses it. See
// docs/architecture/ui-and-shell.md, "Per-window bundles".
const CalibrationPage = preloadableComponent("CalibrationPage", () =>
  import("./CalibrationPage").then((m) => m.CalibrationPage),
);

/** Warms the page's chunk and what it reads first, so even a first visit opens on real values. */
export function preloadCalibrationPanel(): void {
  CalibrationPage.preload();
  void readLedSetupSource().catch((error: unknown) => {
    console.warn("[LumaSync] LED Setup could not read the displays ahead of a visit:", error);
  });
}

interface CalibrationPanelProps {
  /** The strip laid out, as Devices knows it. */
  target: LedSetupTarget;
  /** Back to the strip's page, through the leave guard. */
  onBack: () => void;
}

/** LED Setup on one strip, over Devices. */
export const CalibrationPanel = memo(function CalibrationPanel({ target, onBack }: CalibrationPanelProps) {
  const registerLeaveGuard = useLeaveGuardRegistrar();
  const stripId = target.strip?.id;
  return (
    <CalibrationPage.Component
      // Another strip is another draft, not an edit of this one.
      key={stripId ?? "first-strip"}
      stripId={stripId}
      back={{ label: target.name, onBack }}
      initialConfig={normalizeLedCalibrationConfig(target.strip?.layout ?? undefined)}
      registerLeaveGuard={registerLeaveGuard}
      onNavigateBack={onBack}
      onSaved={(cfg) => {
        // With no port to find it by, the room map falls back to its only strip — the primary's.
        if (!target.primary && target.port === null) return;
        void syncStripLedCount(cfg.totalLeds, target.port).catch((error) => {
          console.error("[LumaSync] Room map strip LED count could not follow the saved layout:", error);
        });
      }}
    />
  );
});
