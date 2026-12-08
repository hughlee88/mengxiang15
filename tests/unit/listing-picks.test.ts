import { describe, expect, it } from "vitest";
import { pickToday, rankSimilar, type PickCandidate } from "@/lib/listing-picks";

const c = (id: string, area: string | null, minMonths: number | null, approvedAt = "2026-12-01T00:00:00Z", sec: "rent" | "estate" = "rent"): PickCandidate => ({ id, sec, area, minMonths, approvedAt });

describe("今日推荐 pickToday", () => {
  it("1-month listings first, then the rest, input (newest) order kept, max n", () => {
    const cards = [c("a", "yeon", 3), c("b", "yeon", 1), c("d", "yeon", null), c("e", "yeon", 1), c("f", "yeon", 2), c("g", "yeon", 6)];
    expect(pickToday(cards, 5).map((x) => x.id)).toEqual(["b", "e", "a", "d", "f"]);
    expect(pickToday(cards, 0)).toEqual([]);
  });
});

describe("相似房源 rankSimilar", () => {
  const cur = c("cur", "nohyeong", 1);
  it("excludes the current listing and other sections; same area first, then closest period, then newest", () => {
    const cands = [
      cur,
      c("est", "nohyeong", 1, "2026-12-05T00:00:00Z", "estate"),
      c("far-old", "yeon", 1, "2026-11-01T00:00:00Z"),
      c("same-3m", "nohyeong", 3),
      c("same-1m-old", "nohyeong", 1, "2026-11-20T00:00:00Z"),
      c("same-1m-new", "nohyeong", 1, "2026-12-03T00:00:00Z"),
      c("far-new", "yeon", 1, "2026-12-04T00:00:00Z"),
      c("same-none", "nohyeong", null),
    ];
    expect(rankSimilar(cur, cands, 3).map((x) => x.id)).toEqual(["same-1m-new", "same-1m-old", "same-3m"]);
    expect(rankSimilar(cur, cands, 10).map((x) => x.id)).toEqual(["same-1m-new", "same-1m-old", "same-3m", "same-none", "far-new", "far-old"]);
  });
  it("returns fewer when there are fewer candidates", () => {
    expect(rankSimilar(cur, [cur], 3)).toEqual([]);
  });
});
