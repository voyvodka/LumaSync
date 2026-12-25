import { render } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";

import { AmbilightStage } from "@/features/mode/ui/ambilight/AmbilightStage";
import { EffectControls } from "@/features/mode/ui/effects/EffectControls";
import { SolidStage } from "@/features/mode/ui/solid/SolidStage";
import { PictureSettings, type PlayingSession } from "@/features/preview/ui/PictureSettings";

import { initI18n } from "../i18n";

// Turkish writes the sign first. The sliders wrote "80%" beside a mode strip that read "%80".
describe("percentages on a Turkish screen", () => {
  beforeAll(() => initI18n("tr"));

  it.each([
    ["Ambilight", <AmbilightStage key="a" ambilight={{ brightness: 0.8, saturation: 1 }} onChange={() => {}} />],
    ["Solid", <SolidStage key="s" solid={{ r: 255, g: 0, b: 0, brightness: 0.8 }} onCommit={() => {}} />],
    ["Effect", <EffectControls key="e" variant="full" effect={{ id: "wave", speed: 0.5, brightness: 0.8 }} onChange={() => {}} />],
    [
      "a test picture",
      <PictureSettings
        key="p"
        session={{ scene: "spiral", sceneBrightness: 0.8 } as PlayingSession}
        onBrightness={() => {}}
        onBlackBars={() => {}}
        explained={null}
        onExplain={() => {}}
      />,
    ],
  ])("%s puts the sign before the number", (_name, stage) => {
    const { container } = render(stage);
    expect(container.textContent).toContain("%80");
    expect(container.textContent).not.toMatch(/\d%/);
  });
});
