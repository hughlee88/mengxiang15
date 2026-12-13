import { describe, expect, it } from "vitest";
import { isReminderQuietHour } from "@/server/notify/service";

const kst = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 13, h - 9, m)); // KST h:m → UTC

describe("inquiry reminder quiet hours (KST 00:00–06:00)", () => {
  it("is quiet from midnight until just before 6 a.m.", () => {
    expect(isReminderQuietHour(kst(0))).toBe(true);
    expect(isReminderQuietHour(kst(3, 30))).toBe(true);
    expect(isReminderQuietHour(kst(5, 59))).toBe(true);
  });
  it("sends again from 6 a.m. and in the evening", () => {
    expect(isReminderQuietHour(kst(6))).toBe(false);
    expect(isReminderQuietHour(kst(14))).toBe(false);
    expect(isReminderQuietHour(kst(23, 59))).toBe(false);
  });
});
