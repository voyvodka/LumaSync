import { describe, expect, it, vi } from "vitest";

import { SECTION_IDS } from "@/shared/contracts/shell";

import { createNavigationStore } from "../navigationStore";

describe("createNavigationStore", () => {
  it("opens on Lights in compact, with no category asked for", () => {
    expect(createNavigationStore().get()).toEqual({
      uiMode: "compact",
      activeSection: SECTION_IDS.LIGHTS,
      deviceCategoryRequest: null,
      visibleDeviceCategory: null,
      visibleStripId: null,
      ledSetup: null,
    });
  });

  it("opens LED Setup over Devices on a strip, in one write", () => {
    const store = createNavigationStore();
    const seen: unknown[] = [];
    store.subscribe(() => seen.push(store.get()));
    store.openLedSetup("strip-2");
    expect(seen).toHaveLength(1);
    expect(store.get()).toMatchObject({ activeSection: SECTION_IDS.DEVICES, ledSetup: { stripId: "strip-2" } });
  });

  // It is a step inside Devices, not a place to come back to.
  it("any other way to a section leaves LED Setup", () => {
    const store = createNavigationStore();
    store.openLedSetup(null);
    store.setActiveSection(SECTION_IDS.DEVICES);
    expect(store.get().ledSetup).toBeNull();
    store.openLedSetup(null);
    store.openSection(SECTION_IDS.LIGHTS);
    expect(store.get().ledSetup).toBeNull();
    store.openLedSetup("strip-1");
    store.closeLedSetup();
    expect(store.get()).toMatchObject({ activeSection: SECTION_IDS.DEVICES, ledSetup: null });
  });

  it("keeps the Devices page's reported category apart from a notice's request", () => {
    const store = createNavigationStore();
    store.setVisibleDeviceCategory("hue");
    expect(store.get().visibleDeviceCategory).toBe("hue");
    expect(store.get().deviceCategoryRequest).toBeNull();

    store.setVisibleDeviceCategory(null);
    expect(store.get().visibleDeviceCategory).toBeNull();
  });

  it("carries the strip a link is about, and the one whose page is open", () => {
    const store = createNavigationStore();
    store.openSection(SECTION_IDS.DEVICES, "strips", "strip-2");
    expect(store.get().deviceCategoryRequest).toMatchObject({ category: "strips", stripId: "strip-2" });

    store.setVisibleDeviceCategory("strips", "strip-2");
    expect(store.get()).toMatchObject({ visibleDeviceCategory: "strips", visibleStripId: "strip-2" });
    store.setVisibleDeviceCategory("hue");
    expect(store.get().visibleStripId).toBeNull();
  });

  it("writes a notice's section and category together, and a repeat of it counts again", () => {
    const store = createNavigationStore();
    const listener = vi.fn();
    store.subscribe(listener);

    store.openSection(SECTION_IDS.DEVICES, "hue");
    expect(listener).toHaveBeenCalledTimes(1);
    const first = store.get().deviceCategoryRequest;
    expect(store.get().activeSection).toBe(SECTION_IDS.DEVICES);
    expect(first?.category).toBe("hue");

    store.openSection(SECTION_IDS.DEVICES, "hue");
    expect(store.get().deviceCategoryRequest).not.toBe(first);
  });

  it("clears the category on any other way in, and keeps it on a plain section set", () => {
    const store = createNavigationStore();
    store.openSection(SECTION_IDS.DEVICES, "strips");

    store.setActiveSection(SECTION_IDS.SYSTEM);
    expect(store.get().deviceCategoryRequest?.category).toBe("strips");

    store.openSection(SECTION_IDS.DEVICES);
    expect(store.get().deviceCategoryRequest).toBeNull();
  });

  it("does not notify for a write that changes nothing", () => {
    const store = createNavigationStore();
    const listener = vi.fn();
    store.subscribe(listener);

    store.setActiveSection(SECTION_IDS.LIGHTS);
    store.setUIMode("compact");
    store.openSection(SECTION_IDS.LIGHTS);
    expect(listener).not.toHaveBeenCalled();

    store.setUIMode("full");
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("leave guard", () => {
  it("runs a move at once when no guard is registered", () => {
    const store = createNavigationStore();
    const proceed = vi.fn<() => void>();
    store.requestLeave(proceed);
    expect(proceed).toHaveBeenCalledTimes(1);
  });

  it("hands a held move to the guard, which decides when (or whether) it runs", () => {
    const store = createNavigationStore();
    let held: (() => void) | null = null;
    store.setLeaveGuard((proceed) => {
      held = proceed;
      return true;
    });
    const proceed = vi.fn<() => void>();
    store.requestLeave(proceed);
    expect(proceed).not.toHaveBeenCalled();

    held!();
    expect(proceed).toHaveBeenCalledTimes(1);
  });

  it("lets a guard with nothing to protect wave the move through", () => {
    const store = createNavigationStore();
    store.setLeaveGuard(() => false);
    const proceed = vi.fn<() => void>();
    store.requestLeave(proceed);
    expect(proceed).toHaveBeenCalledTimes(1);
  });

  it("stops asking once the guard is cleared", () => {
    const store = createNavigationStore();
    store.setLeaveGuard(() => true);
    store.setLeaveGuard(null);
    const proceed = vi.fn<() => void>();
    store.requestLeave(proceed);
    expect(proceed).toHaveBeenCalledTimes(1);
  });
});
