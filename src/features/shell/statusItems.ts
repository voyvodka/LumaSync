import type { TFunction } from "i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { LIGHT_STATE, type LIGHT_STATE_VIEW, type LightState, type LightTone } from "@/features/lights/model/lightState";
import { lightName, lightStateView, type Light, type LightKind } from "@/features/lights/model/lights";
import type { StatusItem, StatusKind } from "./StatusBar";

export interface StatusItemsInput {
  /** CAP is "ok" only while ambilight runs — it is the only frame-consuming mode. */
  ambilightActive: boolean;
  lights: readonly Light[];
  /** Offered by a chip about something to deal with. */
  onOpenLight: (light: Light) => void;
}

const TONE_KIND = {
  lit: "ok",
  rest: "idle",
  wait: "active",
  fault: "active",
} as const satisfies Record<LightTone, StatusKind>;

/** The states a chip says a sentence about: every fault, and a light nobody added yet. */
type HintedState =
  | { [S in LightState]: (typeof LIGHT_STATE_VIEW)[S]["tone"] extends "fault" ? S : never }[LightState]
  | typeof LIGHT_STATE.NOT_SET_UP;

const HINT = {
  notConnected: "shell:statusBar.hint.notConnected",
  openFailed: "shell:statusBar.hint.openFailed",
  noLeds: "shell:statusBar.hint.noLeds",
  unreachable: { usb: "shell:statusBar.hint.notReached", wled: "shell:statusBar.hint.wledSilent", hue: "shell:statusBar.hint.hueUnreachable" },
  repair: "shell:statusBar.hint.repair",
  noArea: "shell:statusBar.hint.noArea",
  noLights: "shell:statusBar.hint.noLights",
  usedElsewhere: "shell:statusBar.hint.usedElsewhere",
  streamStopped: "shell:statusBar.hint.streamStopped",
  notSetUp: { usb: "shell:statusBar.hint.stripNone", wled: "shell:statusBar.hint.stripNone", hue: "shell:statusBar.hint.hueNone" },
} as const satisfies Record<HintedState, TranslationKey | Record<LightKind, TranslationKey>>;

function hintKey(light: Light): TranslationKey | null {
  if (!Object.prototype.hasOwnProperty.call(HINT, light.state)) return null;
  const hint: TranslationKey | Record<LightKind, TranslationKey> = HINT[light.state as HintedState];
  return typeof hint === "string" ? hint : hint[light.kind];
}

/** Status items for the bottom StatusBar: capture (stats for nerds) and one per light. Every chip
 *  pairs its colour with the light's own word; one that is about something to deal with says what, in
 *  one sentence, and offers the page. */
export function buildStatusItems({ ambilightActive, lights, onOpenLight }: StatusItemsInput, t: TFunction): StatusItem[] {
  return [
    {
      key: "cap",
      id: "cap",
      label: t("shell:statusBar.capture"),
      state: ambilightActive ? t("shell:statusBar.captureReady") : "—",
      kind: ambilightActive ? "ok" : "idle",
      nerdStat: true,
    },
    ...lights.map((light): StatusItem => {
      const view = lightStateView(light);
      const hint = hintKey(light);
      return {
        key: light.id,
        id: light.kind,
        label: lightName(light, t),
        state: light.state === LIGHT_STATE.NOT_SET_UP ? "—" : t(view.word),
        kind: light.state === LIGHT_STATE.OFF ? "off" : TONE_KIND[view.tone],
        attention:
          hint === null
            ? undefined
            : {
                hint: t(hint),
                action: t(light.state === LIGHT_STATE.NO_LEDS ? "shell:notices.actions.ledSetup" : "settings:nav.sections.devices"),
                onAction: () => onOpenLight(light),
              },
      };
    }),
  ];
}
