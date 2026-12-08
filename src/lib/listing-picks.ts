/**
 * Pure selection rules for customer listing rails (no DB access; inputs come from the public listing query).
 */

export interface PickCandidate {
  id: string;
  sec: "rent" | "estate";
  area: string | null;
  minMonths: number | null;
  /** ISO time of the (last) approval; newest first */
  approvedAt?: string | null;
}

/**
 * 今日推荐 / 오늘의 추천: up to `n` listings, 1-month-OK rentals (minMonths = 1) first, then the rest; inside each group
 * the input order is kept (the public query already returns the newest approved first).
 */
export function pickToday<C extends Pick<PickCandidate, "minMonths">>(cards: readonly C[], n = 5): C[] {
  const one = cards.filter((c) => c.minMonths === 1);
  const rest = cards.filter((c) => c.minMonths !== 1);
  return [...one, ...rest].slice(0, Math.max(0, n));
}

/**
 * 相似房源 / 비슷한 매물: up to `n` other listings of the same section. Order:
 *  1. same area first,
 *  2. then the closest minimum rental period (unknown periods last),
 *  3. then newest approval (input order as the final tie-break).
 * The current listing is always excluded.
 */
export function rankSimilar<C extends PickCandidate>(current: PickCandidate, candidates: readonly C[], n = 3): C[] {
  const gap = (c: PickCandidate) =>
    current.minMonths === null || c.minMonths === null ? Number.POSITIVE_INFINITY : Math.abs(c.minMonths - current.minMonths);
  const time = (c: PickCandidate) => (c.approvedAt ? Date.parse(c.approvedAt) || 0 : 0);
  return candidates
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => c.id !== current.id && c.sec === current.sec)
    .sort((x, y) => {
      const ax = x.c.area !== null && x.c.area === current.area ? 0 : 1;
      const ay = y.c.area !== null && y.c.area === current.area ? 0 : 1;
      if (ax !== ay) return ax - ay;
      const gx = gap(x.c), gy = gap(y.c);
      if (gx !== gy) return gx < gy ? -1 : 1;
      const tx = time(x.c), ty = time(y.c);
      if (tx !== ty) return ty - tx;
      return x.i - y.i;
    })
    .slice(0, Math.max(0, n))
    .map(({ c }) => c);
}
