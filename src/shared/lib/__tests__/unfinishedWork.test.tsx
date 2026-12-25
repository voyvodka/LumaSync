import { render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { holdUnfinishedWork, isWorkUnfinished, useUnfinishedWork } from "../unfinishedWork";

const Holder = ({ active }: { active: boolean }) => {
  useUnfinishedWork(active);
  return null;
};

afterEach(() => {
  document.body.replaceChildren();
});

describe("unfinished work", () => {
  it("is held for as long as anybody holds it", () => {
    const [first, second] = [holdUnfinishedWork(), holdUnfinishedWork()];
    first();
    first();
    expect(isWorkUnfinished()).toBe(true);
    second();
    expect(isWorkUnfinished()).toBe(false);
  });

  it("is held by a component while it says so, and let go of with it", () => {
    const view = render(<Holder active />);
    expect(isWorkUnfinished()).toBe(true);
    view.rerender(<Holder active={false} />);
    expect(isWorkUnfinished()).toBe(false);
    view.rerender(<Holder active />);
    view.unmount();
    expect(isWorkUnfinished()).toBe(false);
  });

  it.each([
    ["<input>", true],
    ['<input type="text">', true],
    ["<textarea></textarea>", true],
    ['<input type="range">', false],
    ['<input type="checkbox">', false],
    ["<button></button>", false],
  ])("with %s focused is %s", (html, unfinished) => {
    document.body.innerHTML = html;
    (document.body.firstElementChild as HTMLElement).focus();
    expect(isWorkUnfinished()).toBe(unfinished);
  });
});
