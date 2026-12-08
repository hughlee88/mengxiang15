import { describe, expect, it } from "vitest";
import { isRegisteredOffice } from "@/lib/office-badge";

describe("已登记中介 badge rule", () => {
  it("active office with an official registration number → badge", () => {
    expect(isRegisteredOffice({ active: true, regNo: "제50110-2020-00012호" })).toBe(true);
    expect(isRegisteredOffice({ active: true, regNo: "50110-2026-00000" })).toBe(true);
  });
  it("inactive office → no badge", () => {
    expect(isRegisteredOffice({ active: false, regNo: "제50110-2020-00012호" })).toBe(false);
  });
  it("empty or placeholder numbers → no badge", () => {
    for (const regNo of ["", "   ", "확인 중", "确认中", "미정", "TBD", "-", "N/A", "123", null, undefined]) {
      expect(isRegisteredOffice({ active: true, regNo }), String(regNo)).toBe(false);
    }
    expect(isRegisteredOffice(null)).toBe(false);
  });
});
