import { describe, expect, it } from "vitest";

import { HUE_CREDENTIAL_BACKENDS } from "@/shared/contracts/hue";
import {
  isSameHueStartConfig,
  toHueStartConfig,
} from "../hueStartConfig";

describe("toHueStartConfig", () => {
  const complete = {
    lastHueBridge: { ip: "192.168.1.10" },
    hueAppKey: "app-user",
    hueClientKey: "AABBCCDD",
    lastHueAreaId: "area-1",
  };

  it("projects a complete shell state", () => {
    expect(toHueStartConfig(complete)).toEqual({
      bridgeIp: "192.168.1.10",
      username: "app-user",
      clientKey: "AABBCCDD",
      areaId: "area-1",
    });
  });

  it("returns null when bridge or area is missing", () => {
    expect(toHueStartConfig({ ...complete, lastHueBridge: undefined })).toBeNull();
    expect(toHueStartConfig({ ...complete, lastHueAreaId: undefined })).toBeNull();
  });

  it("returns null when no app key and no keychain backend prove a pairing", () => {
    expect(toHueStartConfig({ ...complete, hueAppKey: undefined })).toBeNull();
    expect(toHueStartConfig({ ...complete, hueAppKey: "   " })).toBeNull();
    expect(
      toHueStartConfig({
        ...complete,
        hueAppKey: undefined,
        credentialStorageBackend: HUE_CREDENTIAL_BACKENDS.PLAINTEXT_LEGACY,
      }),
    ).toBeNull();
  });

  it("projects an empty username when the keychain owns the app key", () => {
    expect(
      toHueStartConfig({
        lastHueBridge: { ip: "192.168.1.10" },
        lastHueAreaId: "area-1",
        credentialStorageBackend: HUE_CREDENTIAL_BACKENDS.KEYCHAIN,
      }),
    ).toEqual({
      bridgeIp: "192.168.1.10",
      username: "",
      clientKey: "",
      areaId: "area-1",
    });
  });
});

describe("isSameHueStartConfig", () => {
  const state = {
    lastHueBridge: { ip: "192.168.1.10" },
    hueAppKey: "app-user",
    hueClientKey: "AABBCCDD",
    lastHueAreaId: "area-1",
  };

  it("separates a real change on any of the four fields", () => {
    const base = toHueStartConfig(state);

    expect(isSameHueStartConfig(base, toHueStartConfig({ ...state, lastHueAreaId: "area-2" }))).toBe(false);
    expect(isSameHueStartConfig(base, toHueStartConfig({ ...state, lastHueBridge: { ip: "10.0.0.2" } }))).toBe(false);
    expect(isSameHueStartConfig(base, toHueStartConfig({ ...state, hueAppKey: "other" }))).toBe(false);
    expect(isSameHueStartConfig(base, toHueStartConfig({ ...state, hueClientKey: "FFFF" }))).toBe(false);
  });
});
