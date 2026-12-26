import type { TFunction } from "i18next";

import type { HueChannelPlacement } from "@/shared/contracts/roomMap";
import { IconTrash } from "@/shared/ui/icons";

import { hueChannelDotText } from "../../model/hueChannelLabel";
import type { LightNames } from "../../model/lightNames";
import type { Main, MenuVerb, NumberField, Verb } from "./card";
import { IconDuplicate, IconRotate } from "./dockIcons";
import { Disc } from "./DockParts";
import { IconLock } from "./menuIcons";

/** Where it stands on the floor, the last pair under "More" on every card. */
export function positionFields(
  t: TFunction,
  at: { x: number; y: number },
  disabled: boolean,
  move: (to: { x?: number; y?: number }, held?: boolean) => void,
  { bounds, onScrubEnd }: { bounds?: { x: number; y: number }; onScrubEnd?: () => void } = {},
): NumberField[] {
  const field = (axis: "x" | "y", label: string): NumberField => ({
    key: axis,
    label,
    kind: "number",
    span: 2,
    rank: 3,
    pair: "place",
    unit: "m",
    min: bounds && 0,
    max: bounds?.[axis],
    value: at[axis],
    disabled,
    onScrubEnd,
    onCommit: (next, held) => next !== undefined && move({ [axis]: next }, held),
  });
  return [
    field("x", t("roomMap:inspector.xLabel")),
    field("y", t("roomMap:inspector.yLabel")),
  ];
}

/** Where it faces, in the plan's degrees. With `onRotate` the button that turns it a step sits in the same box. */
export function angleField(t: TFunction, value: number, disabled: boolean, onCommit: NumberField["onCommit"], onRotate?: () => void): NumberField {
  return {
    key: "angle",
    label: t("roomMap:inspector.furnitureRotationLabel"),
    kind: "number",
    span: 2,
    rank: 1,
    unit: "°",
    decimals: 0,
    step: 1,
    min: 0,
    max: 359,
    normalize: (degrees) => ((degrees % 360) + 360) % 360,
    value,
    disabled,
    onCommit,
    action: onRotate && { label: t("roomMap:contextMenu.rotate"), title: `${t("roomMap:contextMenu.rotate")} (R)`, icon: <IconRotate />, onPress: onRotate },
  };
}

/** Locked, a card's next step is to unlock it: its button says so, and "More" has no second one. */
export function lockParts(t: TFunction, locked: boolean, onToggle: () => void): { main?: Main; verbs: MenuVerb[] } {
  return locked
    ? { main: { label: t("roomMap:objectPanel.unlock"), onPress: onToggle }, verbs: [] }
    : { verbs: [{ key: "lock", label: t("roomMap:objectPanel.lock"), icon: <IconLock />, group: "lock", onPress: onToggle }] };
}

export function deleteVerb(t: TFunction, onPress: () => void, disabled = false): Verb {
  return { key: "delete", label: t("roomMap:objectPanel.delete"), icon: <IconTrash />, danger: true, disabled, onPress };
}

/** A step of R. */
export function rotateVerb(t: TFunction, onPress: () => void, disabled = false): Verb {
  return { key: "rotate", label: t("roomMap:contextMenu.rotate"), title: `${t("roomMap:contextMenu.rotate")} (R)`, icon: <IconRotate />, disabled, onPress };
}

/** The same for a TV that hangs, which has no angle but its wall's. `byKey`: R does it too. */
export function nextWallVerb(t: TFunction, onPress: () => void, disabled: boolean, byKey: boolean): Verb {
  const label = t("roomMap:contextMenu.nextWall");
  return { ...rotateVerb(t, onPress, disabled), label, title: byKey ? `${label} (R)` : label };
}

export function duplicateVerb(t: TFunction, onPress: () => void): Verb {
  return { key: "duplicate", label: t("roomMap:contextMenu.duplicate"), icon: <IconDuplicate />, onPress };
}

/** A house light's way under LumaSync: the shown area's Hue lights, one of which takes its place. */
export function driveMain(t: TFunction, channels: readonly HueChannelPlacement[], names: LightNames, onDrive: (channelIndex: number) => void): Main {
  const free = channels.filter((ch) => !ch.locked);
  return {
    label: free.length > 0 ? t("roomMap:inspector.decorDriveLabel") : t("roomMap:inspector.decorDriveNone"),
    accent: true,
    disabled: free.length === 0,
    list: {
      options: free.map((ch) => ({
        value: String(ch.channelIndex),
        label: names.lamp(ch),
        mark: <Disc fill="rgb(255 255 255 / 80%)">{hueChannelDotText(ch.channelId)}</Disc>,
      })),
      onPick: (value) => onDrive(Number(value)),
    },
  };
}
