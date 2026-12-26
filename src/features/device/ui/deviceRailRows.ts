import type { TFunction } from "i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { isThere, lightViewOf } from "@/features/lights/model/lightState";
import { brandName, kindOf } from "@/features/lights/model/lights";
import { LIGHT_BRAND, type LightRow } from "@/shared/contracts/lights";
import type { RailItem } from "@/shared/ui/Rail/Rail";
import { bridgeDisplayName } from "@/features/hue/model/bridgeIdentity";
import { shortPortName, type DeviceRailEntry } from "../model/deviceRail";

type Kind = DeviceRailEntry["kind"];
type EntryOf<K extends Kind> = Extract<DeviceRailEntry, { kind: K }>;

interface RailRowSpec<K extends Kind> {
  label: (entry: EntryOf<K>, t: TFunction) => string;
  /** The heading the row sits under. */
  group: TranslationKey;
  /** Something there to add rather than something already here. */
  ghost: (entry: EntryOf<K>) => boolean;
  /** Whether the row is the act of adding, marked by a plus. */
  plus: (entry: EntryOf<K>) => boolean;
  /** The light it is, for the dot; `null` draws no dot. */
  light: (entry: EntryOf<K>) => LightRow | null;
}

/** One row per kind: a new kind of device fails to compile until it says how its row reads. */
const RAIL_ROWS: { [K in Kind]: RailRowSpec<K> } = {
  strip: {
    label: (entry, t) => stripName(entry, t),
    group: "device:page.rail.strips",
    ghost: () => false,
    plus: () => false,
    light: ({ light }) => light,
  },
  port: {
    label: ({ found, sameNameAsAnother }, t) =>
      t("device:page.rail.addPort", { name: (sameNameAsAnother ? null : found.deviceName) ?? shortPortName(found.address) }),
    group: "device:page.rail.found",
    ghost: () => true,
    plus: () => false,
    light: () => null,
  },
  bridge: {
    label: ({ bridge, sameNameAsAnother }, t) =>
      t("device:page.rail.pairBridge", { name: sameNameAsAnother ? bridge.ip : bridgeDisplayName(bridge.name) }),
    group: "device:page.rail.found",
    ghost: () => true,
    plus: () => false,
    light: () => null,
  },
  hue: {
    label: ({ bridgeName }, t) => (bridgeName === null ? t("device:page.rail.addBridge") : bridgeDisplayName(bridgeName)),
    group: "device:page.rail.hue",
    ghost: ({ bridgeName }) => bridgeName === null,
    plus: ({ bridgeName }) => bridgeName === null,
    light: ({ bridgeName, light }) => (bridgeName === null ? null : light),
  },
  add: {
    label: (_entry, t) => t("device:page.rail.addStrip"),
    group: "device:page.rail.strips",
    ghost: () => true,
    plus: () => true,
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
      return brandName(light.brand, t);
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
  return {
    id: entry.id,
    label: spec.label(narrow, t),
    group: t(spec.group),
    ghost: spec.ghost(narrow),
    plus: spec.plus(narrow),
    dot: view ? { tone: there || view.tone === "lit" ? "on" : "off", label: t(view.word) } : undefined,
    testId: `device-entry-${entry.kind}`,
  };
}
