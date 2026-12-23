import { useCallback, useEffect, useState, type ClipboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";
import { parseHex, rgbToHex } from "@/shared/lib/color";

/** Digits the hex field accepts — `#` lives outside the input. */
export const HEX_DIGITS = 6;

/** Filter before capping, so `#1A2B3C` keeps six digits instead of losing one to the `#`. */
export function sanitizeHexInput(raw: string): string {
  return raw.replace(/[^0-9a-fA-F]/g, "").slice(0, HEX_DIGITS).toUpperCase();
}

interface HexFieldProps {
  /** For the caller's label: `htmlFor` rather than a wrapping one, or the static `#` leaks into the name. */
  id: string;
  /** Hex colour, e.g. `"#ffb020"`; what the field goes back to. */
  value: string;
  /** Called with a normalised hex on Enter and on leaving, never with an incomplete one. */
  onCommit: (hex: string) => void;
  disabled?: boolean;
  compact?: boolean;
  className?: string;
}

/** A colour typed as six digits. */
export function HexField({ id, value, onCommit, disabled = false, compact = false, className }: HexFieldProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(() => sanitizeHexInput(value));
  useEffect(() => setDraft(sanitizeHexInput(value)), [value]);

  const commit = () => {
    const rgb = parseHex(draft);
    if (rgb) onCommit(rgbToHex(rgb));
    else setDraft(sanitizeHexInput(value));
  };

  // `maxLength` would truncate a pasted `#1A2B3C` (or a whitespace-padded one)
  // before the sanitiser ever saw it, so paste is merged by hand instead.
  const paste = useCallback((e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData?.getData("text") ?? "";
    if (!pasted) return;
    e.preventDefault();
    const input = e.currentTarget;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    setDraft(sanitizeHexInput(input.value.slice(0, start) + pasted + input.value.slice(end)));
  }, []);

  return (
    <span
      className={cx(
        "flex flex-1 items-center gap-0.5 rounded border border-line-2 font-mono text-[11px] h-8",
        "focus-within:border-amber",
        "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-amber/60",
        "forced-colors:border-[color:CanvasText]",
        compact ? "min-w-0 px-1.5" : "max-w-[120px] px-2",
        className,
      )}
    >
      <span aria-hidden="true" className="select-none text-ink-faint">
        #
      </span>
      <input
        id={id}
        type="text"
        value={draft}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="characters"
        autoCorrect="off"
        inputMode="text"
        maxLength={HEX_DIGITS}
        pattern="[0-9A-Fa-f]{6}"
        placeholder={t("common:ui.colorPicker.hexPlaceholder")}
        aria-invalid={draft.length !== HEX_DIGITS}
        className="w-full min-w-0 flex-1 border-0 bg-transparent p-0 font-[inherit] text-[length:inherit] text-ink focus:outline-none"
        onChange={(e) => setDraft(sanitizeHexInput(e.target.value))}
        onPaste={paste}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          }
          if (e.key === "Escape") setDraft(sanitizeHexInput(value));
        }}
      />
    </span>
  );
}
