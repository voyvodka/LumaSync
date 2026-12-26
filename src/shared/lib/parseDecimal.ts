const NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)$/;

/** A typed number, with a comma read as the decimal mark the way Turkish writes it. */
export function parseDecimal(text: string): number | null {
  const normalised = text.trim().replace(",", ".");
  return NUMBER.test(normalised) ? Number(normalised) : null;
}
