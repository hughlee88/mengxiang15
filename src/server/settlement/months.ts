/**
 * Settlement months in KST (Asia/Seoul, UTC+9, no daylight saving). Pure.
 * A share belongs to the KST month of its contract's paymentCompletedAt: "2026-12" = [2026-12-01 00:00:00.000 KST,
 * 2027-01-01 00:00:00.000 KST), i.e. the last instant is 2026-12-31 23:59:59.999 KST.
 */
import { ApiError } from "../errors";

/** KST offset — a property of the Asia/Seoul time zone (no DST), not a business value. */
const KST_OFFSET_MS = 9 * 3_600_000;
export const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function assertMonth(month: unknown): string {
  if (typeof month !== "string" || !MONTH_RE.test(month)) throw new ApiError(400, "BAD_MONTH", "월은 YYYY-MM 형식으로 입력하세요.");
  return month;
}

/** KST month (YYYY-MM) of an instant. */
export function kstMonthOf(d: Date): string {
  return new Date(d.getTime() + KST_OFFSET_MS).toISOString().slice(0, 7);
}

/** KST date (YYYY-MM-DD) of an instant. */
export function kstDateOf(d: Date): string {
  return new Date(d.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

/** [start, end) instants of a KST month. */
export function kstMonthRange(month: string): { start: Date; end: Date } {
  const m = MONTH_RE.exec(assertMonth(month))!;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const start = new Date(Date.UTC(y, mo - 1, 1) - KST_OFFSET_MS);
  const end = new Date(Date.UTC(y, mo, 1) - KST_OFFSET_MS);
  return { start, end };
}

export function nextMonth(month: string): string {
  const m = MONTH_RE.exec(assertMonth(month))!;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
}

export function prevMonth(month: string): string {
  const m = MONTH_RE.exec(assertMonth(month))!;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, "0")}`;
}

/**
 * Payout due date: day `dueDay` (setting payout.dueDay) of the month after `month`. Weekends / holidays are NOT moved
 * (kept as configured) — `weekend` tells the UI to show a note.
 */
export function payoutDueDate(month: string, dueDay: number): { date: string; weekend: boolean; note: string } {
  const nm = nextMonth(month);
  const date = `${nm}-${String(dueDay).padStart(2, "0")}`;
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  const weekend = dow === 0 || dow === 6;
  return {
    date,
    weekend,
    note: weekend ? "지급 기한이 주말입니다. 날짜는 옮기지 않았습니다(공휴일도 같음) — 직전 영업일 지급을 권장합니다." : "주말·공휴일이어도 지급 기한 날짜는 옮기지 않습니다.",
  };
}
