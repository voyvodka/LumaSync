import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";

import { cutText } from "./wholeText";

/**
 * A name edited in place: `buttonRef`'s button opens a field on `typed`, Enter or leaving the field
 * keeps what was typed, Esc puts the name back. The field takes `most` characters. `onKeep` hears only a name that
 * changed.
 */
export function useNameDraft(typed: string, most: number, onKeep: (draft: string) => void) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  // A field that closes on a key also blurs as it goes; this makes the second close a no-op.
  const fieldOpen = useRef(false);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editing]);

  const open = () => {
    fieldOpen.current = true;
    setDraft(typed);
    setEditing(true);
  };

  const close = (keep: boolean) => {
    if (!fieldOpen.current) return;
    fieldOpen.current = false;
    const byKey = document.activeElement === inputRef.current;
    setEditing(false);
    // Back to the button when the field closed by key; a click elsewhere keeps its own target.
    if (byKey) requestAnimationFrame(() => buttonRef.current?.focus());
    if (keep && draft.trim() !== typed) onKeep(draft);
  };

  return {
    editing,
    open,
    buttonRef,
    field: {
      ref: inputRef,
      value: draft,
      onChange: (event: ChangeEvent<HTMLInputElement>) => setDraft(cutText(event.target.value, most)),
      onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") {
          event.preventDefault();
          close(true);
        } else if (event.key === "Escape") {
          // What the field stands in closes on Escape too: this one only puts the name back.
          event.preventDefault();
          event.stopPropagation();
          close(false);
        }
      },
      onBlur: () => close(true),
    },
  };
}
