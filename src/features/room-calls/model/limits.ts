/** One message, both ways, in bytes. */
export const MESSAGE_MAX_BYTES = 256 * 1024;
export const CHANGES_MAX = 100;
/** Pieces and what the room is built with. Past it nothing more is put from outside, so a room still fits a message. */
export const THINGS_MAX = 300;
/** The fewest and the most an outline has. */
export const ROOM_CORNERS = [4, 8] as const;
export const NAME_MAX = 40;
export const ID_MAX = 80;
