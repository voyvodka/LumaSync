import type { TFunction } from "i18next";

import { isThere, lightViewOf } from "@/features/lights/model/lightState";
import { calledOf, kindOf } from "@/features/lights/model/lights";
import { LIGHT_BRAND, type LightRow } from "@/shared/contracts/lights";
import type { RailItem } from "@/shared/ui/Rail/Rail";
import { bridgeDisplayName } from "@/features/hue/model/bridgeIdentity";
import type { DeviceRailEntry } from "../model/deviceRail";

type Kind = DeviceRailEntry["kind"];
type EntryOf<K extends Kind> = Extract<DeviceRailEntry, { kind: K }>;

interface RailRowSpec<K extends Kind> {
  label: (entry: EntryOf<K>, t: TFunction) => string;
  /** The row is the act of adding, marked by a plus. */
  adds: boolean;
  /** How many it has to add, drawn at its end. */
  waiting: (entry: EntryOf<K>) => number;
  /** The light it is, for the dot; `null` draws no dot. */
  light: (entry: EntryOf<K>) => LightRow | null;
}

/** One row per kind: a new kind of device fails to compile until it says how its row reads. */
const RAIL_ROWS: { [K in Kind]: RailRowSpec<K> } = {
  strip: {
    label: (entry, t) => stripName(entry, t),
    adds: false,
    waiting: () => 0,
    light: ({ light }) => light,
  },
  hue: {
    label: ({ bridgeName }, t) => (bridgeName === null ? t("hue:page.title") : bridgeDisplayName(bridgeName)),
    adds: false,
    waiting: () => 0,
    light: ({ light }) => light,
  },
  add: {
    label: (_entry, t) => t("lights:stage.addLight"),
    adds: true,
    waiting: ({ plugged }) => plugged,
    light: () => null,
  },
};

/** A strip's name: the user's, else its device's or its brand's, numbered among those of the same kind. */
export function stripName({ light, ordinal }: EntryOf<"strip">, t: TFunction): string {
  if (light.name !== null) return light.name;
  const name = ownName(light, t);
  return ordinal === null ? name : `${name} ${ordinal}`;
}

function ownName(light: LightRow, t: TFunction): string {
  switch (kindOf(light)) {
    case "brand":
      return calledOf(light) ?? t("lights:light.other");
    case "wled":
      return t("device:page.rail.wledStrip", { ip: light.address });
    default:
      return light.brand === null ? t("device:page.rail.unboundStrip") : t("device:page.rail.usbStrip");
  }
}

function rowSpec<K extends Kind>(entry: EntryOf<K>): RailRowSpec<K> {
  return RAIL_ROWS[entry.kind as K];
}

export function railItem(entry: DeviceRailEntry, t: TFunction): RailItem<DeviceRailEntry["id"]> {
  const spec = rowSpec(entry) as RailRowSpec<typeof entry.kind>;
  // TypeScript cannot tie `entry` to the spec its own kind picked; `rowSpec` did.
  const narrow = entry as never;
  const light = spec.light(narrow);
  const view = light && lightViewOf(light);
  // Hue's is filled while it streams; a strip's while it is there to be lit.
  const there = light !== null && light.brand !== LIGHT_BRAND.HUE && isThere(light);
  const waiting = spec.waiting(narrow);
  return {
    id: entry.id,
    label: spec.label(narrow, t),
    group: t("lights:dock.title"),
    ghost: spec.adds,
    plus: spec.adds,
    badge: waiting === 0 ? undefined : { text: String(waiting), label: t("device:page.rail.plugged", { count: waiting }) },
    dot: view ? { tone: there || view.tone === "lit" ? "on" : "off", label: t(view.word) } : undefined,
    testId: `device-entry-${entry.kind}`,
  };
}
