import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { DecimalField } from "@/features/room-map/ui/DecimalField";
import { openMore, renderCard, ROOM } from "@/features/room-map/ui/dock/__tests__/renderCard";
import type { CardTarget } from "@/features/room-map/ui/dock/DockCard";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";

import { initI18n } from "../i18n";

const sofa = { id: "f1", type: "sofa" as const, x: 1, y: 1, width: 2.2, height: 0.9 };
const tv = { x: 1.5, y: 0.1, width: 1.23, height: 0.1 };
const strip = { stripId: "s1", startX: 0, startY: 0, endX: 2, endY: 0, ledCount: 90, ledsPerMeter: 60, mountHeightMeters: 1.35 };
const picture = { id: "p1", kind: "picture" as const, x: 2, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 };
const channel = { channelIndex: 0, x: 0, y: 0, z: 0.1 };

const CARDS: [string, CardTarget, Partial<RoomMapConfig>][] = [
  ["a piece", { kind: "furniture", item: sofa }, { furniture: [sofa] }],
  ["the screen", { kind: "tv", tv }, { tvAnchor: tv }],
  ["a strip", { kind: "usb", strip }, { usbStrips: [strip] }],
  ["a picture", { kind: "picture", item: picture }, { structures: [picture] }],
  ["a Hue light", { kind: "hueChannel", channel }, { hueChannels: [channel] }],
];

/** Everything a reader or a screen reader meets: text, tooltips, field values and their spoken form. */
const readable = () =>
  [...document.body.querySelectorAll("*")]
    .flatMap((el) => [
      ...[...el.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent),
      el.getAttribute("title"),
      el.getAttribute("aria-label"),
      el.getAttribute("aria-valuetext"),
      el instanceof HTMLInputElement && el.type === "text" ? `${el.value} ${el.placeholder}` : null,
    ])
    .filter((text) => text && /\d[.,]\d/.test(text));

// "4,4 m" in one place and "2.20 m" in another.
describe("decimals on a Turkish screen", () => {
  beforeAll(() => initI18n("tr"));

  it.each(CARDS)("%s is measured with a comma, in every place it says a number", async (_name, target, config) => {
    renderCard(target, { config: { ...ROOM, ...config } });
    await screen.findByTestId("dock-card");
    if (screen.queryByTestId("dock-more")) openMore();
    const said = readable();
    expect(said.length).toBeGreaterThan(0);
    expect(said.filter((text) => /\d\.\d/.test(text!))).toEqual([]);
  });

  it.each(["1,75", "1.75"])("takes %s typed, and shows it with a comma", (typed) => {
    const onCommit = vi.fn<(next: number, held?: boolean) => void>();
    const { rerender } = render(<DecimalField label="Width" value={1.2} unit="m" onCommit={onCommit} />);
    const input = screen.getByRole<HTMLInputElement>("spinbutton");
    expect(input.value).toBe("1,20");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: typed } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(1.75, false);
    rerender(<DecimalField label="Width" value={1.75} unit="m" onCommit={onCommit} />);
    expect(input.value).toBe("1,75");
    expect(input.getAttribute("aria-valuetext")).toBe("1,75 m");
  });

  it("steps from the default a field shows while it is empty", () => {
    const onCommit = vi.fn<(next: number | undefined, held?: boolean) => void>();
    render(<DecimalField label="Height" optional value={undefined} placeholder="0,95" onCommit={onCommit} />);
    fireEvent.keyDown(screen.getByRole("spinbutton"), { key: "ArrowUp" });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(1, false);
  });
});
