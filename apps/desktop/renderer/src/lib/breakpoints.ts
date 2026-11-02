/** Narrow layout uses inspector as drawer. Wide = 3 columns. */
export const INSPECTOR_DRAWER_MAX = 1100;

export function isNarrowLayout(width: number): boolean {
  return width < INSPECTOR_DRAWER_MAX;
}
