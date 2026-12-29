/**
 * Lights by id. A light is one row of one list: a USB strip, a WLED device, the Hue entertainment area.
 * The list says how each one is, whatever drives it and whatever key it is saved under, so a window
 * needs no rule of its own for that.
 *
 * Rust alone makes the list, from the saved strips, the saved outputs and what is connected now
 * (docs/architecture/contracts-and-state.md, "The list of lights").
 *
 * Rust handoff: `src-tauri/src/lights/`.
 */

import type { HueFixture } from "./roomMap";
import type { LedCalibrationConfig } from "./calibration";
import type { LedChipType, LedColorOrder, LedWhiteTone, SerialBaud, SerialFirmwareInfo } from "./device";
import type { HueOffBehavior } from "./hue";
import type lightBrands from "./lightBrands.json";
import type { CommandStatusOf } from "./status";
import type { StripTape } from "./strips";

export const LIGHTS_COMMANDS = {
  /** The list with each light's state. Never waits for a light or a mode change, never rejects. */
  GET_LIGHTS: "get_lights",
  /** Look for lights on the network while the add page is open. Asked again every 20 s: Rust stops by itself
   *  30 s after the last time, and when the main window hides or reloads. USB devices are listed without it. */
  START_LIGHT_SEARCH: "start_light_search",
  STOP_LIGHT_SEARCH: "stop_light_search",
  /** Ask the one address the user typed, and nobody else. With no `brand` every offered one that answers is asked,
   *  and the first that does has it. What answers joins `found`. A brand that never answers has to be named, with
   *  what it cannot say (`settings`), and joins as it was typed. */
  FIND_LIGHT_AT: "find_light_at",
  /** Every brand there is: whether this build adds lights of it, whether this computer can reach one, and what the
   *  user has to do for it. Never changes while the app runs. */
  GET_LIGHT_BRANDS: "get_light_brands",
  /** Wait for somebody to press the button of a found light (`foundId`) or of one in the list (`id`), for a minute.
   *  A found light then `needs` nothing more, until the search ends; one in the list takes its new key at once. The
   *  pairing before this one stops, and so does this one when the search or the page ends. */
  PAIR_LIGHT: "pair_light",
  /** The pairing under way answers with `LIGHT_PAIR_STOPPED`. */
  STOP_PAIRING: "stop_pairing",
  /** Make a found device a light of its own, switched on. The others keep their rows; what cannot run
   *  beside it is switched off. A light of another brand is asked how it is before it is saved, with nothing
   *  changed on it. Of `settings`, `zones` and `universe` count, and what was said with its address does too. */
  ADD_LIGHT: "add_light",
  /** Give a light another device: a new controller, port or address. It keeps its id, name, layout and
   *  hardware, and its USB brand when the new controller says nothing of itself. One without a device is
   *  switched on by it. A light of another brand takes a device of that brand alone. */
  REPLACE_LIGHT: "replace_light",
  /** Everything the user sets on a light, except whether it is on: that is `apply_outputs`. */
  UPDATE_LIGHT: "update_light",
  /** Three beats of white on this light alone, over whatever runs. Answers once they are over. */
  BLINK_LIGHT: "blink_light",
  /** The same on a light of another brand that was found and is not in the list yet: which of two that are called the
   *  same it is. Answers once it is as it was. */
  BLINK_FOUND: "blink_found",
  /** One try now, also for a light that waits for the user, or that the running mode asked and did not
   *  get. Hue gets a fresh stream, also in place of one that is up. Answers before it is over: the list says
   *  what comes of it. */
  RETRY_LIGHT: "retry_light",
  /** Off the light and out of the list. The others keep their switch; what the room map drew of it stays. A light
   *  of another brand is put back to what it was, which is waited for up to 3 s. */
  FORGET_LIGHT: "forget_light",
  /** The text a user can send us of a light of another brand: what they see, what the light is and says, and its last
   *  steps. Nothing in it tells one home or device from another, and the app sends it nowhere. */
  REPORT_LIGHT: "report_light",
  /** The page of Windows on which an app is let through its firewall, for `allowInFirewall`. */
  OPEN_FIREWALL_SETTINGS: "open_firewall_settings",
} as const;

export const LIGHTS_EVENTS = {
  /** The payload is a {@link LightsSnapshot}. Sent to the main window when it changes, at most four
   *  times a second. */
  CHANGED: "lights://changed",
} as const;

/** Opaque and stable. The Hue area is `"hue"`; tell it by its brand, not by this. */
export type LightId = string;

/** The Hue area's, for what is said to it before or without its row. */
export const HUE_LIGHT_ID: LightId = "hue";

/** Every brand there is a driver for, and Hue. `lightBrands.json` is the one source, which Rust reads too; what
 *  each entry holds is in {@link LightBrandInfo}. Which of them this build offers is `offered` of the list. */
export type LightBrand = keyof typeof lightBrands;

/** The brands that have pages and keys of their own. */
export const LIGHT_BRAND = {
  LUMASYNC: "lumasync",
  ADALIGHT: "adalight",
  WLED: "wled",
  HUE: "hue",
} as const satisfies Record<string, LightBrand>;

/** One entry of `lightBrands.json`. */
export interface LightBrandInfo {
  /** As its maker writes it, in every language. */
  label: string;
  /** What a light of it is called instead, by what the user says it runs. */
  variants?: Partial<Record<LightVariant, string>>;
  /** What it looks like, for its drawing. */
  form: "strip" | "bars" | "bulb" | "panels" | "box" | "keyboard" | "board";
  /** Where it is reached. */
  by: "network" | "usb" | "computer";
  /** What the user has to do before it can be added: nothing, a setting elsewhere, a button on it, a cable, or
   *  its address. */
  way: "found" | "setting" | "button" | "cable" | "address";
  /** What it cannot say of itself, or says wrongly. */
  asks: (keyof LightSettings)[];
  hardware: (keyof LightHardware)[];
  /** A typed address can be asked for it, or is taken as typed. */
  byAddress: boolean;
  /** Adding it signs its maker's app out. */
  signsOut: boolean;
  /** One connection of it can have several lights, as a board has headers. Each is a light of its own. */
  parts: boolean;
}

/** The two framings of a USB strip. */
export type UsbLightBrand = typeof LIGHT_BRAND.LUMASYNC | typeof LIGHT_BRAND.ADALIGHT;

/** `get_light_brands`: one brand on this computer. */
export interface LightBrandOffer {
  brand: LightBrand;
  /** This build adds lights of it: as in `offered` of the list. */
  offered: boolean;
  /** This system can reach one, whether this build offers it or not. */
  reachable: boolean;
  /** `button`: it gives its key to whoever presses it (`pair_light`). `address`: no search finds it. */
  way: LightBrandInfo["way"];
}

/** `drgb`: ESPHome, which takes the older of two protocols. */
export type LightVariant = "drgb" | "tasmota";

/** What a light cannot say of itself, or says wrongly. Which of these a brand takes is in its `asks`. */
export interface LightSettings {
  /** How many it has, one by one or in groups. */
  zones?: number;
  /** The first DMX universe. */
  universe?: number;
  /** What the controller runs. */
  variant?: LightVariant;
  /** It shows colours between its zones. */
  blend?: boolean;
}

export const LIGHT_STATE = {
  /** Switched off, or let go of for this session, and nothing is sent to it. */
  OFF: "off",
  /** Switched on, and no mode lights it now. With a `reason` its last try came to that, but for `setZoneCount`. */
  READY: "ready",
  OPENING: "opening",
  /** A mode lights it. Of Solid nothing tells whether its colour still arrives. Its one `reason` is
   *  `setZoneCount`. */
  LIT: "lit",
  /** It answered and has stopped, or what a running mode sends does not arrive; `detail` has the code
   *  of that. LumaSync goes on trying. */
  SILENT: "silent",
  UNPLUGGED: "unplugged",
  /** Another app has it, until the user does something about it (Try again, a pairing, another area) or it
   *  streams again. */
  TAKEN: "taken",
  /** Nothing helps but the user; `reason` says what. */
  BLOCKED: "blocked",
} as const;

export type LightState = (typeof LIGHT_STATE)[keyof typeof LIGHT_STATE];

/** Why it is not lit, or not as it could be. Free of brands: one sentence each, for every light. */
export const LIGHT_REASON = {
  /** Not one answer yet, or none any more from a bridge. */
  NO_ANSWER: "noAnswer",
  /** Another program has the port. */
  PORT_IN_USE: "portInUse",
  /** Not a USB adapter LumaSync opens. */
  PORT_REFUSED: "portRefused",
  PERMISSION_DENIED: "permissionDenied",
  REPLUG: "replug",
  /** It has a layout and no device: forgotten, or never saved by the build that wrote the file. */
  NO_DEVICE: "noDevice",
  /** Nobody has said how many LEDs it has. A strip that is `lit` or `ready` takes one colour meanwhile, so there it
   *  is a hint and nothing is wrong; a light that is `blocked` for it takes none. */
  SET_ZONE_COUNT: "setZoneCount",
  /** There is no key for it, or it is refused. */
  NEEDS_PAIRING: "needsPairing",
  /** The entertainment area is gone, empty or not chosen. */
  NO_LIGHTS: "noLights",
  /** An earlier session still holds the bridge. */
  HELD: "held",
  OTHER_APP: "otherApp",
  /** A later build saved it, and this one does not know what it is. */
  NEWER_VERSION: "newerVersion",
  /** This build knows its brand and does not drive it. */
  NOT_OFFERED: "notOffered",
  /** A search finds it, and its answers to questions never arrive: another program has them, or a firewall that
   *  nobody can ask. */
  UNHEARD: "unheard",
  /** The same, and Windows says that its firewall lets nothing in for LumaSync. It is tried again once it does. */
  ALLOW_IN_FIREWALL: "allowInFirewall",
  PRESS_BUTTON: "pressButton",
  ALLOW_LOCAL_CONTROL: "allowLocalControl",
  UPDATE_FIRMWARE: "updateFirmware",
  POWER_CYCLE: "powerCycle",
  SET_UNIVERSE: "setUniverse",
  /** Windows lights it itself. */
  SWITCH_OFF_DYNAMIC_LIGHTING: "switchOffDynamicLighting",
  /** What answers at its address is another light. It is looked for elsewhere. */
  OTHER_DEVICE: "otherDevice",
  /** A model no driver is for. */
  UNSUPPORTED: "unsupported",
  /** It is tried again by itself, so an open keychain is enough. */
  KEYCHAIN_LOCKED: "keychainLocked",
  /** LumaSync could not open it, a mode asked it and it did not start, or the mode that lit it broke; the
   *  log has it. */
  FAULT: "fault",
} as const;

export type LightReason = (typeof LIGHT_REASON)[keyof typeof LIGHT_REASON];

/** What a strip's controller has to be told. A value this build cannot read is left out. */
export interface LightHardware {
  chipType?: LedChipType;
  colorOrder?: LedColorOrder;
  /** Kept whatever the brand is, and used with Adalight alone. */
  serialBaud?: SerialBaud;
  whiteTone?: LedWhiteTone;
}

export interface LightRow {
  id: LightId;
  /** `null`: it has no device, or one a newer build knows. `reason` says which. One that is `newerVersion` or
   *  `notOffered` has no switch and can only be renamed and forgotten. */
  brand: LightBrand | null;
  /** The user's name. `null`: named after its device. */
  name: string | null;
  /** What the USB adapter, the Hue Bridge or a light of another brand calls itself, while that is known. */
  deviceName: string | null;
  /** The port or the IP address, for a light that has one. */
  address: string | null;
  /** Its switch, as it is saved: `enabled`, and its output among the saved ones. False for a brand this build
   *  does not drive, whatever is saved. */
  on: boolean;
  /** Its own half of that, whatever the outputs are. The first strip that has it is the one a setting
   *  with no strip named applies to. Always true for Hue, whose output is its own. */
  enabled: boolean;
  state: LightState;
  reason: LightReason | null;
  /** The port's, the device's or the run's own code, for the "Why" line and the log. The one that is
   *  named is a `fault` of its own: the mode that lit it broke, and Try again starts it anew. */
  detail: "LIGHTING_WORKER_STOPPED" | (string & {}) | null;
  layout: LedCalibrationConfig | null;
  /** What is known of the strip itself. `null`: nothing. */
  tape: StripTape | null;
  hardware: LightHardware;
  /** How many LEDs the device says it has, now or when it was last there. No USB strip says so. Compared with
   *  the larger of the layout's total and `tape.leds`. */
  deviceZones: number | null;
  /** What an Off does to it. `null` for a light that has nothing to go back to, and for one that never said
   *  whether it has. */
  afterOff: HueOffBehavior | null;
  /** What a LumaSync firmware said of itself at the last connect. */
  firmware: SerialFirmwareInfo | null;
  /** `null` for a strip, a WLED device and Hue, which have pages of their own, and for a brand this build does not
   *  drive. */
  device: LightDevice | null;
}

export type LightSide = "left" | "top" | "right" | "bottom";

export interface LightPlaceSide {
  side: LightSide;
  /** Its zones run the other way round the screen. */
  turned?: boolean;
}

/** Who says how many zones it has: itself, a table of its models, or the user. */
export const LIGHT_COUNT_FROM = {
  DEVICE: "device",
  TABLE: "table",
  USER: "user",
} as const;

export type LightCountFrom = (typeof LIGHT_COUNT_FROM)[keyof typeof LIGHT_COUNT_FROM];

/** What a device or one of several lights on it is, where that says so. */
export const LIGHT_PART_KIND = {
  KEYBOARD: "keyboard",
  MOUSE: "mouse",
  GRAPHICS_CARD: "graphicsCard",
  MEMORY: "memory",
  MOTHERBOARD: "motherboard",
  MOUSE_PAD: "mousePad",
  HEADSET: "headset",
  HEADSET_STAND: "headsetStand",
  GAMEPAD: "gamepad",
  SPEAKERS: "speakers",
  MICROPHONE: "microphone",
  /** Something in the computer, the device does not say what. */
  CASE: "case",
} as const;

export type LightPartKind = (typeof LIGHT_PART_KIND)[keyof typeof LIGHT_PART_KIND];

/** Which product is on the cable. */
export interface LightUsb {
  vid: number;
  pid: number;
}

/** What only a light of another brand has: what it says of itself, now or when it was last open, and what was set on
 *  it. */
export interface LightDevice {
  /** Its name until the user gives it one: one of several on a device by its own, any other by its maker. Two that are
   *  called the same are told apart by a number. */
  called: string;
  partKind: LightPartKind | null;
  /** What the user says it is, and looks like everywhere. Nothing else writes it. */
  look: HueFixture | null;
  usb: LightUsb | null;
  model: string | null;
  /** One lamp, a row of zones, or panels that know their places. */
  shape: "point" | "chain" | "surface" | null;
  /** Where it runs, unless the row's `layout` says it or the room has it elsewhere. With none of them it is one
   *  colour, the picture's. */
  sides: LightPlaceSide[] | null;
  /** The open room has a place for it: a `LampStructure`, or a strip that names it. */
  inRoom: boolean;
  settings: LightSettings;
  /** The numbers of zones it can have, where it offers a choice. */
  counts: number[];
  countFrom: LightCountFrom | null;
  /** It is lit, and this would make it better. */
  hint: LightReason | null;
  /** It says when a picture arrived. Of one that never does the page says "sent", and not "on". */
  confirmed: boolean;
  /** The order it takes its colours in by itself, now or when it was last open, while `hardware` sets none. */
  colorOrder: LedColorOrder | null;
}

/** What stands between a found device and an add: its button (`pair_light`), or how many zones it has (`settings`). */
export type LightNeeds = "pairing" | "zones";

/** A device a light can be made of: a USB adapter LumaSync opens, what answered on the network or on this
 *  computer, or a USB device that is no serial port. */
export interface FoundLight {
  /** Opaque, and the same for the same device while it is there. */
  foundId: string;
  /** What it can be. Two brands share a USB adapter, and nothing opens a port to find out before it is added. */
  brands: LightBrand[];
  deviceName: string | null;
  /** What the device says it is. WLED and USB adapters say none. */
  model: string | null;
  /** What the user said it runs, with its address. */
  variant: LightVariant | null;
  /** The port or the IP address. Empty for a device that has neither: it is named by its brand. */
  address: string;
  /** Which light of its device, for one that has several. Known once the device was added: it answers with
   *  `LIGHT_HAS_PARTS`, and its lights stand here in its place. */
  part: number | null;
  partKind: LightPartKind | null;
  usb: LightUsb | null;
  needs: LightNeeds | null;
  /** How many LEDs it says it has, or the user said with its address. */
  deviceZones: number | null;
  /** The light this is already, switched on or not. */
  lightId: LightId | null;
  /** The one light of its kind whose device is not there: the page asks whether this is it. */
  maybeLightId: LightId | null;
}

export const LIGHT_SEARCH_STATE = {
  IDLE: "idle",
  SEARCHING: "searching",
  /** The first round is over; what turns up later still joins. */
  LISTENING: "listening",
  /** No search on this computer: lights are added by address. */
  UNSUPPORTED: "unsupported",
  FAILED: "failed",
} as const;

export type LightSearchState = (typeof LIGHT_SEARCH_STATE)[keyof typeof LIGHT_SEARCH_STATE];

export interface LightsSnapshot {
  /** Strictly increasing. Events are sent outside the lock, so a reader drops an older one. */
  revision: number;
  /** Strips and WLED devices, then other brands, each in the order they were added; Hue last. A light never moves
   *  for its state. */
  lights: LightRow[];
  /** Serial ports whenever they are plugged in; all others, a typed address among them, until the search
   *  ends. Of the network 64 at most, the first that came. */
  found: FoundLight[];
  search: LightSearchState;
  /** The brands a light can be added of. */
  offered: LightBrand[];
}

type Clearable<T> = { [K in keyof T]?: T[K] | null };

/**
 * What {@link LIGHTS_COMMANDS.UPDATE_LIGHT} changes. Absent leaves a field, `null` clears it.
 * `hardware`, `tape` and `settings` are merged field by field, the rest is replaced whole. A strip takes the first
 * five; the Hue area `afterOff` alone, and a brand this build does not drive the name alone. A light of another brand
 * takes `name`, `look`, its places, `afterOff` where it has something to go back to, and what its brand's entry names.
 */
export interface LightChange {
  /** Trimmed, and cut after 40 characters. */
  name?: string | null;
  layout?: LedCalibrationConfig | null;
  /** Between the two framings of a USB strip, and nothing else. */
  brand?: UsbLightBrand;
  hardware?: Clearable<LightHardware>;
  tape?: Clearable<StripTape>;
  afterOff?: HueOffBehavior | null;
  /** Of `layout` and `sides` one is said, and clears the other. A lamp or panels take one side. */
  sides?: LightPlaceSide[] | null;
  /** `null` goes back to what the light says it is. */
  look?: HueFixture | null;
  settings?: Clearable<LightSettings>;
}

// One union per command, each exactly what its Rust constructor puts on `status.code`.

export const FIND_LIGHT_STATUS = {
  FOUND: "LIGHT_FOUND",
  /** Not an address, or not one in the local network. */
  ADDRESS_INVALID: "LIGHT_ADDRESS_INVALID",
  NO_ANSWER: "LIGHT_NO_ANSWER",
  /** Something answered, and it is not this brand. */
  OTHER_DEVICE: "LIGHT_OTHER_DEVICE",
  /** The named brand never answers, so the user has to say this too: `details` is `zones` or `universe`. */
  NEEDS_SETTING: "LIGHT_NEEDS_SETTING",
} as const;

export const ADD_LIGHT_STATUS = {
  ADDED: "LIGHT_ADDED",
  /** `lightId` says which light it is. */
  ALREADY_ADDED: "LIGHT_ALREADY_ADDED",
  /** Unplugged, or no longer among the search's answers. */
  GONE: "LIGHT_GONE",
  /** It is there and could not be opened: `reason`, with the port's or the device's own code in `details`.
   *  Nothing was saved. */
  NOT_OPENED: "LIGHT_NOT_OPENED",
  /** 32 lights is the most. */
  LIMIT_REACHED: "LIGHT_LIMIT_REACHED",
  NOT_SAVED: "LIGHT_NOT_SAVED",
  /** The user has to say this too: `details` is `zones`, `universe`, or `brand` where several share an adapter. */
  NEEDS_SETTING: "LIGHT_NEEDS_SETTING",
  /** Its lights are in `found` now, to be added one by one. */
  HAS_PARTS: "LIGHT_HAS_PARTS",
  /** The system's keychain did not take its key, which is kept nowhere else. Nothing was saved. */
  SECRET_NOT_SAVED: "LIGHT_SECRET_NOT_SAVED",
} as const;

export const REPLACE_LIGHT_STATUS = {
  REPLACED: "LIGHT_REPLACED",
  /** The device is a light already; `lightId` says which. */
  ALREADY_ADDED: "LIGHT_ALREADY_ADDED",
  GONE: "LIGHT_GONE",
  /** As for an add. The light keeps the device it had. */
  NOT_OPENED: "LIGHT_NOT_OPENED",
  NOT_FOUND: "LIGHT_NOT_FOUND",
  /** The Hue area, whose bridge page pairs and forgets, a light this build does not drive, or a device of another
   *  brand than the light's. */
  UNSUPPORTED: "LIGHT_UNSUPPORTED",
  NOT_SAVED: "LIGHT_NOT_SAVED",
  /** These three as for an add. */
  NEEDS_SETTING: "LIGHT_NEEDS_SETTING",
  HAS_PARTS: "LIGHT_HAS_PARTS",
  SECRET_NOT_SAVED: "LIGHT_SECRET_NOT_SAVED",
} as const;

export const PAIR_LIGHT_STATUS = {
  PAIRED: "LIGHT_PAIRED",
  /** The minute is over. `details`: `pressButton` or `allowLocalControl`, which is what the light waited for. */
  BUTTON_NOT_SEEN: "LIGHT_BUTTON_NOT_SEEN",
  /** It gives no key, whoever asks. */
  REFUSED: "LIGHT_PAIR_REFUSED",
  STOPPED: "LIGHT_PAIR_STOPPED",
  NO_ANSWER: "LIGHT_NO_ANSWER",
  /** No longer among the search's answers. */
  GONE: "LIGHT_GONE",
  NOT_FOUND: "LIGHT_NOT_FOUND",
  /** Such a light has no key. The Hue Bridge is paired on its own page. */
  UNSUPPORTED: "LIGHT_UNSUPPORTED",
  /** The keychain or the settings did not take it, and the light keeps the key it had. */
  SECRET_NOT_SAVED: "LIGHT_SECRET_NOT_SAVED",
} as const;

export const UPDATE_LIGHT_STATUS = {
  UPDATED: "LIGHT_UPDATED",
  NOT_FOUND: "LIGHT_NOT_FOUND",
  /** `details` names the field, as in `hardware.colorOrder`. Nothing was changed. */
  INVALID: "LIGHT_INVALID",
  NOT_SAVED: "LIGHT_NOT_SAVED",
} as const;

export const BLINK_LIGHT_STATUS = {
  BLINKED: "LIGHT_BLINKED",
  /** It is switched off, not connected, does not answer, or never took the picture. What ran before goes
   *  on. */
  NOT_REACHED: "LIGHT_NOT_REACHED",
  /** A test or a preview scene has the lights. */
  BUSY: "LIGHT_BUSY",
  NOT_FOUND: "LIGHT_NOT_FOUND",
  /** The Hue area: its lights blink one by one, `identify_hue_lights`. Of what was found: a strip, a light of the
   *  list, or a device whose lights are not told one by one yet. */
  UNSUPPORTED: "LIGHT_UNSUPPORTED",
} as const;

export const FIREWALL_SETTINGS_STATUS = {
  /** Windows was asked for the page. A policy can keep it shut all the same, and nothing says so. */
  OPENED: "FIREWALL_SETTINGS_OPENED",
  /** Not on Windows. */
  UNSUPPORTED: "FIREWALL_SETTINGS_UNSUPPORTED",
  FAILED: "FIREWALL_SETTINGS_FAILED",
} as const;

export const RETRY_LIGHT_STATUS = {
  RETRYING: "LIGHT_RETRYING",
  /** Switched off, without a device, or let go of for another WLED device: there is nothing to try. */
  SWITCHED_OFF: "LIGHT_SWITCHED_OFF",
  NOT_FOUND: "LIGHT_NOT_FOUND",
} as const;

export const FORGET_LIGHT_STATUS = {
  FORGOTTEN: "LIGHT_FORGOTTEN",
  NOT_FOUND: "LIGHT_NOT_FOUND",
  /** The Hue Bridge: its own page forgets it. */
  UNSUPPORTED: "LIGHT_UNSUPPORTED",
  /** Not written, or the lighting would not let go of it. It is still in the list. */
  NOT_SAVED: "LIGHT_NOT_SAVED",
  /** It is out of the list, and `details` says what is left: `light`, which is still being put back. */
  PARTIAL: "LIGHT_FORGET_PARTIAL",
} as const;

export const REPORT_LIGHT_STATUS = {
  REPORTED: "LIGHT_REPORTED",
  /** No light of another brand has this id. */
  NOT_FOUND: "LIGHT_NOT_FOUND",
} as const;

/** What the user sees of a light that does not do what it should. */
export const LIGHT_SEEN = {
  DARK: "dark",
  COLOURS: "colours",
  LATE: "late",
  STOPS: "stops",
  OTHER: "other",
} as const;

export type LightSeen = (typeof LIGHT_SEEN)[keyof typeof LIGHT_SEEN];

type Code<T> = T[keyof T];
export type FindLightStatusCode = Code<typeof FIND_LIGHT_STATUS>;
export type AddLightStatusCode = Code<typeof ADD_LIGHT_STATUS>;
export type ReplaceLightStatusCode = Code<typeof REPLACE_LIGHT_STATUS>;
export type UpdateLightStatusCode = Code<typeof UPDATE_LIGHT_STATUS>;
export type BlinkLightStatusCode = Code<typeof BLINK_LIGHT_STATUS>;
export type FirewallSettingsStatusCode = Code<typeof FIREWALL_SETTINGS_STATUS>;
export type RetryLightStatusCode = Code<typeof RETRY_LIGHT_STATUS>;
export type ForgetLightStatusCode = Code<typeof FORGET_LIGHT_STATUS>;
export type PairLightStatusCode = Code<typeof PAIR_LIGHT_STATUS>;
export type ReportLightStatusCode = Code<typeof REPORT_LIGHT_STATUS>;

/** None of the commands rejects. */
export interface LightCommandResult<TCode extends string> {
  status: CommandStatusOf<TCode>;
  /** The list as it is by then, so the window need not wait for the event. */
  snapshot: LightsSnapshot;
}

/** `find_light_at`. */
export interface FindLightResult {
  status: CommandStatusOf<FindLightStatusCode>;
  /** What to hand to `add_light` or `replace_light`; `null` unless one was found. */
  foundId: string | null;
  snapshot: LightsSnapshot;
}

/** `report_light`. */
export interface LightReportResult {
  status: CommandStatusOf<ReportLightStatusCode>;
  /** English, some thousand characters at most, for the user to read and to copy. */
  text: string | null;
  snapshot: LightsSnapshot;
}

/** `add_light` and `replace_light`. */
export interface LightDeviceResult<TCode extends string> {
  status: CommandStatusOf<TCode>;
  /** The light it became, or already is. */
  lightId: LightId | null;
  /** With `LIGHT_NOT_OPENED` alone. */
  reason: LightReason | null;
  snapshot: LightsSnapshot;
}
