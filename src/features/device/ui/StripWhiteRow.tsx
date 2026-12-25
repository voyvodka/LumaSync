import { useTranslation } from "react-i18next";

import { whiteToneOf } from "@/features/strips/model/stripSelectors";
import { FIRMWARE_PROFILE, LED_CHIP_TYPE, LED_WHITE_TONE, type LedWhiteTone } from "@/shared/contracts/device";
import type { StripHardware } from "@/shared/contracts/strips";
import { ChoiceStrip } from "@/shared/ui/ChoiceStrip/ChoiceStrip";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { SettingRow } from "@/shared/ui/SettingRow/SettingRow";

export interface StripWhiteRowProps {
  hardware: StripHardware;
  onChange: (patch: Pick<StripHardware, "whiteTone">) => void;
}

const TONE_LABEL = {
  [LED_WHITE_TONE.WARM]: "lights:led.whiteTone.warm",
  [LED_WHITE_TONE.NEUTRAL]: "lights:led.whiteTone.neutral",
  [LED_WHITE_TONE.COOL]: "lights:led.whiteTone.cool",
} as const satisfies Record<LedWhiteTone, string>;
const TONES = Object.keys(TONE_LABEL) as LedWhiteTone[];

/** The colour of the strip's white LEDs. Only for a chip that has them, under the firmware that is
 *  sent them: Adalight carries three bytes a pixel whatever the chip. */
export function StripWhiteRow({ hardware, onChange }: StripWhiteRowProps) {
  const { t } = useTranslation();
  const label = t("lights:led.whiteTone.label");
  const tone = whiteToneOf(hardware);
  const hasWhite =
    hardware.chipType === LED_CHIP_TYPE.SK6812_RGBW && hardware.firmwareProfile !== FIRMWARE_PROFILE.ADALIGHT;
  return (
    <Reveal open={hasWhite}>
      <SettingRow
        label={label}
        hint={t("lights:led.whiteTone.hint")}
        testId="strip-white"
        control={
          <ChoiceStrip
            label={label}
            value={tone}
            options={TONES.map((value) => ({ value, label: t(TONE_LABEL[value]) }))}
            onChange={(next) => {
              if (next !== tone) onChange({ whiteTone: next as LedWhiteTone });
            }}
            testIdPrefix="strip-white-"
          />
        }
      />
    </Reveal>
  );
}
