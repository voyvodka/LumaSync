import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { FURNITURE_CATALOGUE, type FurnitureVariant } from "@/shared/contracts/roomMap";

import { ModelGrid } from "../ModelGrid";
import { modelPicture } from "../pictures";

const CHAIRS = FURNITURE_CATALOGUE.chair.variants.map((value) => ({ value, name: value, picture: modelPicture("chair", value) }));
const show = (picked?: FurnitureVariant) => {
  const onPick = vi.fn<(variant: FurnitureVariant | undefined) => void>();
  render(<ModelGrid models={CHAIRS} picked={picked} auto="Auto · dining" onPick={onPick} />);
  return onPick;
};
const tile = (name: string) => screen.getByRole("button", { name });

describe("ModelGrid", () => {
  it("shows each model by its picture and its name, and opens on the one picked", () => {
    show("bench");
    expect(tile("bench")).toHaveFocus();
    expect(tile("bench")).toHaveAttribute("aria-pressed", "true");
    expect(tile("Auto · dining")).toHaveAttribute("aria-pressed", "false");
    for (const { name } of CHAIRS) expect(tile(name).querySelector("img")!.getAttribute("src")).toContain(`chair-${name}`);
  });

  it("walks its rows of four with the arrows, and hands over what is pressed", () => {
    const onPick = show();
    expect(tile("Auto · dining")).toHaveFocus();
    const step = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
    step("ArrowDown");
    step("ArrowRight");
    step("ArrowDown");
    expect(tile("beanbag")).toHaveFocus();
    fireEvent.click(tile("beanbag"));
    expect(onPick).toHaveBeenLastCalledWith("beanbag");
    fireEvent.click(tile("Auto · dining"));
    expect(onPick).toHaveBeenLastCalledWith(undefined);
  });
});
