import type { FitInsets } from "../../model/flatRoom";

/** The dock's outer height: one row, a 16 px name over a 32 px value, with 10 px around it. It never
 *  changes with what it shows, so nothing moves under the pointer. */
export const DOCK_HEIGHT_PX = 68;
/** Its gap from the canvas's bottom edge. */
export const DOCK_BOTTOM_PX = 12;
/** Where the line over the dock stands, that names the keys or says what happened. */
export const DOCK_LINE_BOTTOM_PX = DOCK_BOTTOM_PX + DOCK_HEIGHT_PX + 10;
const DOCK_LINE_PX = 26;
/** From the canvas's foot, what words over the room keep clear of: that line, and the dock under it. */
export const ROOM_MAP_FOOT_PX = DOCK_LINE_BOTTOM_PX + DOCK_LINE_PX + 4;
/** What a fit keeps the room clear of: the switch and corner row above, the dock below. */
export const ROOM_MAP_FIT_INSETS: FitInsets = { top: 48, bottom: DOCK_HEIGHT_PX + DOCK_BOTTOM_PX + 8 };
/** The templates drawer over the dock: a previewed room is fitted above it, not under its cards. */
const TEMPLATES_DRAWER_PX = 112;
export const ROOM_MAP_PREVIEW_INSETS: FitInsets = { top: ROOM_MAP_FIT_INSETS.top, bottom: ROOM_MAP_FIT_INSETS.bottom + TEMPLATES_DRAWER_PX };
/** The lights beside the room in View. */
export const LIGHTS_PANEL_PX = 272;
const LIGHTS_PANEL_LEFT_PX = 12;
/** What the open list keeps the room clear of, from the left. */
export const LIGHTS_PANEL_INSET_PX = LIGHTS_PANEL_LEFT_PX + LIGHTS_PANEL_PX + 8;
