/**
 * 공인중개사법 시행규칙 [별표 1] as amended 2021-10-19, 주택 — written from the statute text (owner's message
 * 2026-12-10), NOT copied from the migration. Rates in bp (상한요율), caps 한도액 in 원, bounds [min, max).
 */
export type CapRow = [deal: "SALE" | "LEASE", min: number, max: number | null, bp: number, cap: number | null];

export const DRAFT_2021_HOUSING: CapRow[] = [
  ["SALE", 0, 50_000_000, 60, 250_000],
  ["SALE", 50_000_000, 200_000_000, 50, 800_000],
  ["SALE", 200_000_000, 900_000_000, 40, null],
  ["SALE", 900_000_000, 1_200_000_000, 50, null],
  ["SALE", 1_200_000_000, 1_500_000_000, 60, null],
  ["SALE", 1_500_000_000, null, 70, null],
  ["LEASE", 0, 50_000_000, 50, 200_000],
  ["LEASE", 50_000_000, 100_000_000, 40, 300_000],
  ["LEASE", 100_000_000, 600_000_000, 30, null],
  ["LEASE", 600_000_000, 1_200_000_000, 40, null],
  ["LEASE", 1_200_000_000, 1_500_000_000, 50, null],
  ["LEASE", 1_500_000_000, null, 60, null],
];
