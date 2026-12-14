const UNITS = ['B', 'kB', 'MB', 'GB'] as const;

/** Format a byte count for people, like "245.1 kB" (decimal units). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return String(bytes);
  const sign = bytes < 0 ? '-' : '';
  let value = Math.abs(bytes);
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const digits = unit === 0 ? 0 : 1;
  return `${sign}${value.toFixed(digits)} ${UNITS[unit] ?? 'B'}`;
}

/** Share of the original size that was saved, as a percentage with one decimal. */
export function savedPercent(originalSize: number, finalSize: number): number {
  if (originalSize <= 0) return 0;
  return Math.round(((originalSize - finalSize) / originalSize) * 1000) / 10;
}
