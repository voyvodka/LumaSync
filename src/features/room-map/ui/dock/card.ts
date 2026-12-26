import type { ReactNode } from "react";

import type { StateTone } from "@/shared/ui/StateWord/StateWord";

import type { DockOption } from "./DockPicker";

export interface HeightStop {
  /** The word on its button; `title` says it whole. */
  label: string;
  title: string;
  at: number;
  on: boolean;
  onPress: () => void;
}

export interface HeightChange {
  /** Dragged onto the stop rather than to a height of its own. */
  stop: boolean;
  /** One more step of a drag under way. */
  held: boolean;
  /** Typed whole: nothing is let go after it, so it is saved as it lands. */
  typed: boolean;
}

interface FieldPlace {
  key: string;
  /** Names the value: over it, and to a screen reader. */
  label: string;
  /** Over the value where it says more than the name does ("Model · auto"). */
  caption?: string;
  hint?: string;
  /** Columns of the bar: 40 px each with 8 px between, so every edge falls on one grid whatever the card. */
  span: 1 | 2 | 3 | 4;
  /** Columns where the window is narrow, and where it is wide. */
  narrow?: 3;
  wide?: 5;
  /** 1 stays longest as the bar narrows; 3 is always under "More". */
  rank: 1 | 2 | 3;
  /** Shown together or not at all, and side by side under "More". */
  pair?: string;
}

export interface NumberField extends FieldPlace {
  kind: "number";
  value: number | undefined;
  placeholder?: string;
  /** Empty is a value of its own: the default the placeholder shows. */
  optional?: boolean;
  unit?: string;
  /** The unit where the language writes it first: "%40". */
  prefix?: string;
  min?: number;
  max?: number;
  step?: number;
  decimals?: number;
  normalize?: (value: number) => number;
  unitSwitch?: { label: string; onPress: () => void };
  /** A button at the end of its box, for what steps the value. */
  action?: { label: string; title?: string; icon: ReactNode; onPress: () => void };
  disabled?: boolean;
  testId?: string;
  onCommit: (next: number | undefined, held?: boolean) => void;
  onScrubEnd?: () => void;
}

export interface HeightField extends FieldPlace {
  kind: "height";
  /** Metres off the floor, where it stands now. */
  value: number;
  min: number;
  max: number;
  /** Set where the height is the app's own until one is given: clearing the field goes back to it. */
  fallback?: { inUse: boolean; onRestore: (held?: boolean) => void };
  disabled?: boolean;
  valueText?: string;
  onChange: (next: number, change: HeightChange) => void;
  /** Let go after a drag. */
  onRelease?: () => void;
  /** Given up mid-drag: drops a height only shown; false when its steps were saved as they came. */
  onCancel?: () => boolean;
}

/** A height set on the stick beside the thing in the room, and nowhere else. */
export interface StickField extends Omit<HeightField, Exclude<keyof FieldPlace, "key" | "label" | "hint">> {
  stop?: HeightStop;
}

export interface PickField extends FieldPlace {
  kind: "pick";
  value: string;
  /** On the button where the option's own name is longer than it need be there. */
  shown?: string;
  options: readonly DockOption<string>[];
  disabled?: boolean;
  testId?: string;
  /** What opens in place of the list of names. */
  panel?: (pick: (value: string) => void) => ReactNode;
  panelWidth?: number;
  onChange: (next: string) => void;
}

export interface NodeField extends FieldPlace {
  kind: "node";
  node: ReactNode;
}

export type Field = NumberField | HeightField | PickField | NodeField;

export interface Verb {
  key: string;
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  title?: string;
  onPress: () => void;
}

/** A verb left of the main one, with its word beside the icon where the row has room for that and all its fields. */
export interface LeadVerb extends Verb {
  /** Short, beside the icon; `label` says the whole of it. */
  word: string;
}

/** A row under "More": its icon, its word and, where it is on, a check. */
export interface MenuVerb extends Omit<Verb, "icon" | "danger"> {
  icon: ReactNode;
  pressed?: boolean;
  /** What does something to the piece (as when absent), what leads to another page, and the lock, in that order. */
  group?: "piece" | "away" | "lock";
}

export interface Main {
  label: string;
  /** The other word it shows, whose width it keeps: wider when busy, it pushed a value out of the row. */
  otherLabel?: string;
  icon?: ReactNode;
  /** Amber only where it is what to do next. */
  accent?: boolean;
  disabled?: boolean;
  busy?: boolean;
  title?: string;
  testId?: string;
  /** After the icons, and as wide as what a single piece has there: they stay where that has them. */
  last?: boolean;
  onPress?: () => void;
  /** Opens a list instead. */
  list?: { options: readonly DockOption<string>[]; onPick: (value: string) => void };
}

/** What a card shows, said once by the kind it is for; the bar and the height stick lay it out. */
export interface Card {
  id: string;
  mark: ReactNode;
  /** A drawing 44 px wide, shown at its own size. */
  wideMark?: boolean;
  name: string;
  /** The name for a narrow bar, where the whole of it would be cut short. */
  shortName?: string;
  /** Absent for a kind with no name of its own, and while it is locked. */
  onRename?: (name: string) => void;
  /** What it is or how it stands, over the name. `short` is for a narrow bar. */
  status: { text: string; short?: string; tone?: StateTone; warn?: boolean; title?: string } | null;
  /** With no values beside it, the name and the state take the width they need. */
  roomy?: boolean;
  /** What is wrong with it now, first under "More". */
  note?: string;
  /** What the main button would do, behind an ⓘ beside its word there. */
  mainHint?: string;
  main?: Main;
  /** In the bar, most used first. */
  quick: readonly Field[];
  /** How high it hangs or stands, on the stick beside it. */
  stick?: StickField;
  /** Under "More", always. */
  more: readonly Field[];
  lead?: LeadVerb;
  verbs: readonly Verb[];
  moreVerbs: readonly MenuVerb[];
}

/** Each kind's card: built from the map, handed to whatever lays it out. */
export type CardRender = (card: Card) => ReactNode;
