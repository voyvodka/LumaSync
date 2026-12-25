export interface ChipWidth {
  id: string;
  width: number;
}

export interface PackedChips {
  /** One or two rows of ids, in order. */
  rows: string[][];
  /** Something is left out, so the last row keeps room for the way to the rest. */
  more: boolean;
}

function pack(chips: readonly ChipWidth[], width: number, gap: number, kept: number): PackedChips {
  const rows: string[][] = [[]];
  let used = 0;
  for (const chip of chips) {
    const second = rows.length === 2;
    if (rows[rows.length - 1]!.length > 0 && used + chip.width > width - (second ? kept : 0)) {
      if (second) return { rows, more: true };
      rows.push([]);
      used = 0;
      if (chip.width > width - kept) return { rows, more: true };
    }
    rows[rows.length - 1]!.push(chip.id);
    used += chip.width + gap;
  }
  return { rows, more: false };
}

/** Whole chips in at most two rows; where not all of them fit, the second leaves `moreWidth` free. */
export function packChips(chips: readonly ChipWidth[], width: number, gap: number, moreWidth: number): PackedChips {
  const whole = pack(chips, width, gap, 0);
  if (!whole.more) return whole;
  const packed = pack(chips, width, gap, moreWidth + gap);
  // The last one fits only where the way to the rest would stand.
  return packed.more ? packed : { rows: packed.rows, more: false };
}
