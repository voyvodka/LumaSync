/** The grid's step: finer in a narrow room. */
export function gridStepMetres(widthMeters: number): number {
  return widthMeters < 4 ? 0.5 : 1.0;
}
