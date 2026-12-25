/** How the editor draws the room: in 3D, the same from straight above, or as a flat picture. */
export const EDIT_STAGES = { ROOM: "room", ABOVE: "above", FLAT: "flat" } as const;
export type EditStage = (typeof EDIT_STAGES)[keyof typeof EDIT_STAGES];
