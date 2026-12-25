import { useEffect, useState } from "react";

import { isEditableTarget } from "@/shared/lib/editableTarget";

const PRESSABLE_SELECTOR =
  'button, a[href], summary, [role="button"], [role="tab"], [role="radio"], [role="checkbox"], [role="switch"], [role="menuitem"], [role="option"]';

/** Space is held, and a drag moves the view instead of what it lands on. A space typed into a field is text, and one on
 *  a button presses it: taking those left every control in the window dead to the keyboard while the editor was open. */
export function useSpaceHeld(): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key !== " " || isEditableTarget(e.target) || (e.target instanceof Element && e.target.matches(PRESSABLE_SELECTOR))) return;
      // Keeps the page from scrolling under a pan.
      e.preventDefault();
      if (!e.repeat) setHeld(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === " ") setHeld(false);
    };
    // A key let go in another window sends no keyup here.
    const blur = () => setHeld(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);
  return held;
}
