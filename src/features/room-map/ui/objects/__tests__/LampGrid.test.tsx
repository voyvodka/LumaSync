import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { FIXTURE_ORDER } from "@/features/room-view/model/lampFamily";

import { LampGrid } from "../LampGrid";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => (opts ? `${key} ${JSON.stringify(opts)}` : key),
  }),
}));

const show = (props: Partial<Parameters<typeof LampGrid>[0]> = {}) => {
  const onPick = vi.fn<Parameters<typeof LampGrid>[0]["onPick"]>();
  render(<LampGrid picked={null} said="signe" onPick={onPick} {...props} />);
  return onPick;
};
const search = () => screen.getByRole("textbox", { name: "roomMap:inspector.lampSearch" });
const tiles = () => within(screen.getByTestId("lamp-grid")).getAllByRole("button");
const type = (value: string) => fireEvent.change(search(), { target: { value } });

describe("LampGrid", () => {
  it("shows what the bridge says first, then a picture of every look, the one in use marked", () => {
    show({ picked: "neonRope" });
    expect(tiles()).toHaveLength(FIXTURE_ORDER.length + 1);
    expect(tiles()[0]).toHaveTextContent("roomMap:inspector.modelAuto");
    expect(tiles().filter((tile) => tile.getAttribute("aria-pressed") === "true")).toEqual([screen.getByRole("button", { name: "roomMap:view.family.neonRope" })]);
    const pictures = tiles().map((tile) => tile.querySelector("img")?.getAttribute("src"));
    expect(pictures).toEqual(["signe", ...FIXTURE_ORDER].map((look) => expect.stringContaining(`lampPictures/${look}`)));
  });

  it("goes back to the bridge's word from the first, and picks a look from the rest", () => {
    const onPick = show();
    fireEvent.click(tiles()[0]!);
    expect(onPick).toHaveBeenLastCalledWith(null);
    fireEvent.click(screen.getByRole("button", { name: "roomMap:view.family.ceilingPanel" }));
    expect(onPick).toHaveBeenLastCalledWith("ceilingPanel");
  });

  it("finds a lamp by its model, says it under the look, and takes it on Enter", () => {
    const onPick = show();
    type("glide wall");
    expect(tiles()).toHaveLength(1);
    expect(tiles()[0]).toHaveTextContent("Govee Glide Wall Light H6062");
    expect(fireEvent.keyDown(search(), { key: "Enter" }), "the press reaches nothing else").toBe(false);
    expect(onPick).toHaveBeenLastCalledWith("lightLines");
  });

  it("says so when it finds nothing, and takes nothing on Enter", () => {
    const onPick = show();
    type("zzz");
    expect(screen.getByRole("status")).toHaveTextContent("roomMap:inspector.lampSearchNone");
    fireEvent.keyDown(search(), { key: "Enter" });
    type("");
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(onPick).not.toHaveBeenCalled();
  });

  it("is walked by the arrows from the field on", () => {
    show();
    search().focus();
    fireEvent.keyDown(search(), { key: "ArrowDown" });
    expect(tiles()[0]).toHaveFocus();
    fireEvent.keyDown(tiles()[0]!, { key: "ArrowDown" });
    expect(tiles()[1]).toHaveFocus();
  });
});
