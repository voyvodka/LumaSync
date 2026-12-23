interface PromptOnConnectionInput {
  hasCalibration: boolean;
  alreadyPrompted: boolean;
}

/**
 * The user just connected a strip and no LED layout is saved: the moment to
 * point at LED Setup. A prompt, never a navigation — the user stays on the
 * page they connected from. Only the user's connect is announced; a strip
 * Rust brings back never prompts, or a user who has not drawn a layout would
 * be nudged on every launch.
 */
export function shouldPromptLedSetupOnConnection(
  input: PromptOnConnectionInput,
): boolean {
  return !input.alreadyPrompted && !input.hasCalibration;
}
