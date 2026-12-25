import { useEffect, useState } from "react";

/** How long a button says what became of the copy before it reads as the action again. */
const SAID_MS = 1_800;

export type CopyState = "idle" | "copied" | "failed";

/** Copies text at a press and says for a moment whether it worked; `what` names it in the log. */
export function useCopyText(what: string): { state: CopyState; copy: (text: string) => Promise<void> } {
  // A new object for each press, so one pressed again counts its time anew.
  const [said, setSaid] = useState<{ state: CopyState }>({ state: "idle" });

  useEffect(() => {
    if (said.state === "idle") return undefined;
    const timer = window.setTimeout(() => setSaid({ state: "idle" }), SAID_MS);
    return () => window.clearTimeout(timer);
  }, [said]);

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setSaid({ state: "copied" });
    } catch (err) {
      console.error(`[LumaSync] copying ${what} failed:`, err);
      setSaid({ state: "failed" });
    }
  }
  return { state: said.state, copy };
}
