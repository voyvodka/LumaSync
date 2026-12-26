import { describe, expect, it } from "vitest";

import { type PictureKind, PICTURES } from "../pictures";

const KINDS = Object.keys(PICTURES) as PictureKind[];

/** A 2D context that records what is drawn, so two draws can be compared. */
function recordingContext() {
  const calls: string[] = [];
  const gradient = () => ({ addColorStop: (offset: number, color: string) => calls.push(`stop ${offset} ${color}`) });
  const ctx = new Proxy(
    {},
    {
      get: (_target, name: string) => {
        if (name === "createLinearGradient" || name === "createRadialGradient") {
          return (...args: number[]) => {
            calls.push(`${name} ${args.join(",")}`);
            return gradient();
          };
        }
        return (...args: unknown[]) => calls.push(`${name} ${args.join(",")}`);
      },
      set: (_target, name: string, value: unknown) => {
        calls.push(`${name}=${typeof value === "object" ? "gradient" : String(value)}`);
        return true;
      },
    },
  ) as CanvasRenderingContext2D;
  return { ctx, calls };
}

describe("the app's own pictures", () => {
  // A run must be repeatable: the same moment draws the same frame.
  it.each(KINDS)("%s draws the same frame for the same moment", (kind) => {
    const first = recordingContext();
    const second = recordingContext();
    PICTURES[kind](first.ctx, 1920, 1080, 4321);
    PICTURES[kind](second.ctx, 1920, 1080, 4321);
    expect(first.calls.length).toBeGreaterThan(0);
    expect(second.calls).toEqual(first.calls);
  });

  it.each(KINDS)("%s moves with time", (kind) => {
    const early = recordingContext();
    const later = recordingContext();
    PICTURES[kind](early.ctx, 1920, 1080, 1000);
    PICTURES[kind](later.ctx, 1920, 1080, 1600);
    expect(later.calls).not.toEqual(early.calls);
  });
});
