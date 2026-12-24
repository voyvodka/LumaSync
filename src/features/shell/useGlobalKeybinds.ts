/**
 * useGlobalKeybinds — owns every global keyboard shortcut the shell
 * advertises in the status bar + mode strip.
 *
 * Before this hook existed the `⌥1/⌥2/⌥3/⌘,` badges were decorative only —
 * no keydown listener matched them, so the UI lied about what it could do.
 * Now every badge rendered from `KEYBIND_REGISTRY` is backed by a handler
 * here.
 *
 * ## Layout safety
 * The mode digits are matched by `event.code`, not `event.key`. On TR keyboards
 * `Alt+1` produces `event.key === "¡"` while `event.code` remains `Digit1`.
 * The settings comma is the other way round, matched by the character: the key
 * that prints it is `Backslash` on TR-Q, where the `Comma` key types `ö`.
 *
 * ## Focus suppression
 * Fields that take text (a text `<input>`, `<textarea>`, `contenteditable`)
 * swallow the shortcut; a slider or a checkbox does not. Without this guard `⌥1` while a rename input is focused would
 * flip the lighting mode mid-edit.
 *
 * ## Consumers
 * Wire this hook from `App.tsx` once — the handler map routes each
 * `KeybindAction` to the correct shell callback (mode dispatch, section
 * switch).
 */

import { useEffect, useRef } from "react";

import {
  KEYBIND_ACTIONS,
  type KeybindAction,
  type KeybindDefinition,
  type KeybindPlatform,
  getKeybindDefinition,
  resolveKeybindPlatform,
} from "@/shared/contracts/shell";
import { takesText } from "@/shared/lib/editableTarget";
import { isModalOpen } from "@/shared/lib/modalOpen";

/**
 * Callback map — each action in `KEYBIND_ACTIONS` maps to a handler the
 * shell wires up (mode dispatch, section switch). An absent action is
 * treated as unbound and skipped.
 */
export type KeybindHandlers = Partial<Record<KeybindAction, () => void>>;

interface UseGlobalKeybindsOptions {
  /**
   * Platform override for deterministic tests. Production code should
   * leave this unset so `resolveKeybindPlatform()` inspects `navigator`.
   */
  platform?: KeybindPlatform;
  /**
   * Disable the hook entirely — used during the UI-mode fade so shortcuts
   * do not fire mid-transition.
   */
  disabled?: boolean;
}

function keyMatches(event: KeyboardEvent, definition: KeybindDefinition): boolean {
  return definition.key === undefined ? event.code === definition.code : event.key === definition.key;
}

function modifierMatches(event: KeyboardEvent, definition: KeybindDefinition): boolean {
  switch (definition.modifier) {
    case "alt":
      // `altKey` covers macOS Option and Windows/Linux Alt. Reject combined
      // meta/ctrl so `Ctrl+Alt+1` (system-level shortcut on some distros)
      // does not double-fire.
      return event.altKey && !event.metaKey && !event.ctrlKey;
    case "meta":
      return event.metaKey && !event.altKey && !event.ctrlKey;
    case "ctrl":
      return event.ctrlKey && !event.altKey && !event.metaKey;
    default:
      return false;
  }
}

/**
 * Wire every entry in `handlers` to a matching platform-aware keybind.
 *
 * The listener is attached to `document` on mount and removed on unmount
 * (cleanup asserted in tests via `removeEventListener` spy).
 */
export function useGlobalKeybinds(
  handlers: KeybindHandlers,
  options: UseGlobalKeybindsOptions = {},
): void {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const { platform, disabled = false } = options;

  useEffect(() => {
    if (disabled) return undefined;

    const resolvedPlatform = platform ?? resolveKeybindPlatform();
    const definitions: Array<[KeybindAction, KeybindDefinition]> = (
      Object.values(KEYBIND_ACTIONS) as KeybindAction[]
    ).map((action) => [action, getKeybindDefinition(action, resolvedPlatform)]);

    const onKeyDown = (event: KeyboardEvent) => {
      // A modal owns the keyboard: its focus trap holds Tab and Escape only.
      if (isModalOpen() || takesText(event.target)) return;

      for (const [action, definition] of definitions) {
        if (!keyMatches(event, definition)) continue;
        if (!modifierMatches(event, definition)) continue;
        const handler = handlersRef.current[action];
        if (!handler) continue;

        event.preventDefault();
        event.stopPropagation();
        // A held key is one press: Off is taken while its last one is still on its way.
        if (!event.repeat) handler();
        return;
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [disabled, platform]);
}
