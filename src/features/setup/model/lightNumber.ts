/** Rust keeps a count and a universe in sixteen bits. */
const MOST = 65_535;

export const isCount = (text: string): boolean => /^\d{1,5}$/.test(text.trim()) && Number(text) > 0 && Number(text) <= MOST;
