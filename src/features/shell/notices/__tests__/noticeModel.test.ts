import { describe, expect, it } from "vitest";

import { SECTION_IDS } from "@/shared/contracts/shell";

import { currentNoticeView, isShownByView, NOTICE_VIEW, saidOnView, stripNoticeView } from "../noticeModel";

describe("currentNoticeView", () => {
  it("names Devices → Hue only while full mode shows it", () => {
    const hue = { uiMode: "full", activeSection: SECTION_IDS.DEVICES, ledSetup: null, visibleDeviceCategory: "hue", visibleStripId: null } as const;
    expect(currentNoticeView(hue)).toBe(NOTICE_VIEW.DEVICES_HUE);
    expect(currentNoticeView({ ...hue, visibleDeviceCategory: "strips" })).toBeNull();
    expect(currentNoticeView({ ...hue, visibleDeviceCategory: null })).toBeNull();
    expect(currentNoticeView({ ...hue, activeSection: SECTION_IDS.LIGHTS })).toBeNull();
  });

  it("names the very strip whose page is open, and none on the page that adds one", () => {
    const strips = { uiMode: "full", activeSection: SECTION_IDS.DEVICES, ledSetup: null, visibleDeviceCategory: "strips" } as const;
    expect(currentNoticeView({ ...strips, visibleStripId: "strip-2" })).toBe(stripNoticeView("strip-2"));
    expect(stripNoticeView("strip-2")).not.toBe(stripNoticeView("strip-1"));
    expect(currentNoticeView({ ...strips, visibleStripId: null })).toBeNull();
    expect(currentNoticeView({ ...strips, visibleStripId: "strip-2", ledSetup: { stripId: "strip-2" } })).toBeNull();
  });

  // LED Setup covers the page: a Hue notice must not wait for a page no one can see.
  it("names nothing while LED Setup covers Devices", () => {
    expect(
      currentNoticeView({ uiMode: "full", activeSection: SECTION_IDS.DEVICES, ledSetup: { stripId: null }, visibleDeviceCategory: "hue", visibleStripId: null }),
    ).toBeNull();
  });

  // Compact has no Devices page, so nothing it shows may be hidden for one.
  it("names nothing in compact, whatever the store still holds", () => {
    expect(
      currentNoticeView({ uiMode: "compact", activeSection: SECTION_IDS.DEVICES, ledSetup: null, visibleDeviceCategory: "hue", visibleStripId: null }),
    ).toBeNull();
  });
});

describe("saidOnView", () => {
  it("counts on the lights' words only where the lights are listed", () => {
    expect(saidOnView({ uiMode: "compact", activeSection: SECTION_IDS.DEVICES })).toEqual(["lights", "compact"]);
    expect(saidOnView({ uiMode: "full", activeSection: SECTION_IDS.LIGHTS })).toEqual(["lights"]);
    for (const activeSection of [SECTION_IDS.DEVICES, SECTION_IDS.ROOM_MAP, SECTION_IDS.SYSTEM]) {
      expect(saidOnView({ uiMode: "full", activeSection })).toEqual([]);
    }
  });
});

describe("isShownByView", () => {
  it("matches a notice to the view it names, and never to no view", () => {
    expect(isShownByView({ shownBy: NOTICE_VIEW.DEVICES_HUE }, NOTICE_VIEW.DEVICES_HUE)).toBe(true);
    expect(isShownByView({ shownBy: NOTICE_VIEW.DEVICES_HUE }, null)).toBe(false);
    expect(isShownByView({}, NOTICE_VIEW.DEVICES_HUE)).toBe(false);
  });
});
