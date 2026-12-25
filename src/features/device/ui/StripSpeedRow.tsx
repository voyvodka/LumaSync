import { useState } from "react";
import { useTranslation } from "react-i18next";

import { DEFAULT_SERIAL_BAUD, FIRMWARE_PROFILE, SERIAL_BAUD_RATES, type SerialBaud } from "@/shared/contracts/device";
import type { StripHardware } from "@/shared/contracts/strips";
import { serialBaudOf } from "@/features/strips/model/stripSelectors";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowButton, RowNote, SettingRow } from "@/shared/ui/SettingRow/SettingRow";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";
import { ValueList } from "@/shared/ui/ValueList/ValueList";


export interface StripSpeedRowProps {
  hardware: StripHardware;
  connected: boolean;
  /** The lights are using the strip, so its port cannot be opened to listen. */
  inUse: boolean;
  checking: boolean;
  onChange: (patch: Pick<StripHardware, "serialBaud">) => void;
  /** Listens for the board at this speed; the health row shows what came of it. */
  onCheck: (baudRate: SerialBaud) => void;
}

/**
 * The speed the strip's port runs at. Only an Adalight sketch can be built for another than the usual
 * one, so any other firmware has no row.
 */
export function StripSpeedRow({ hardware, connected, inUse, checking, onChange, onCheck }: StripSpeedRowProps) {
  const { t, i18n } = useTranslation();
  const label = t("device:strip.row.speed");
  const baud = serialBaudOf(hardware);
  const number = new Intl.NumberFormat(i18n?.language);
  // On a lit strip there is nothing to listen for: it lights at the new speed, or it does not.
  const [askedInUse, setAskedInUse] = useState(false);
  if (askedInUse && !inUse) setAskedInUse(false);

  return (
    <Reveal open={hardware.firmwareProfile === FIRMWARE_PROFILE.ADALIGHT}>
      <SettingRow
        label={label}
        hint={t("device:strip.hint.speed", { usual: number.format(DEFAULT_SERIAL_BAUD) })}
        testId="strip-speed"
        control={
          <>
            {connected ? (
              <RowButton
                disabled={checking}
                aria-busy={checking || undefined}
                onClick={() => (inUse ? setAskedInUse(true) : onCheck(baud))}
                data-testid="strip-speed-check"
              >
                <StateSwap
                  fit
                  state={checking ? "busy" : "idle"}
                  faces={{ idle: t("device:strip.action.checkSpeed"), busy: t("device:strip.action.checking") }}
                />
              </RowButton>
            ) : null}
            <ValueList
              label={label}
              valueLabel={t("device:strip.speed.current", { speed: number.format(baud) })}
              value={baud}
              items={SERIAL_BAUD_RATES}
              render={(speed) => number.format(speed)}
              disabled={checking}
              onPick={(serialBaud) => onChange({ serialBaud })}
              testId="strip-speed-value"
            />
          </>
        }
      >
        <Reveal open={askedInUse}>
          {askedInUse ? (
            <RowNote tone="status" testId="strip-speed-in-use">
              {t("device:strip.speed.inUse")}
            </RowNote>
          ) : null}
        </Reveal>
      </SettingRow>
    </Reveal>
  );
}
