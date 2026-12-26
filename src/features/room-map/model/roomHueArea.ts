export interface RoomMapHueArea {
  /** Cached active entertainment area id from shellStore — used when authoring Hue zones. */
  hueAreaId: string | null;
  hueBridgeConfigured: boolean;
  /** The paired bridge's address, which identify needs; the key comes from the keychain. */
  hueBridgeIp: string | null;
}

/** What stands for it until the settings answer. */
export const UNREAD_HUE_AREA: RoomMapHueArea = { hueAreaId: null, hueBridgeConfigured: false, hueBridgeIp: null };

/** Whether the settings have answered, by failing to as well. */
export const isAreaRead = (area: RoomMapHueArea): boolean => area !== UNREAD_HUE_AREA;
