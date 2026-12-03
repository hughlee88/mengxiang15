import { describe, expect, it } from "vitest";
import { eulReul, finalJong, iGa, ro, withRo } from "@/lib/josa";

describe("Korean particles (josa)", () => {
  it("로 / 으로 (ㄹ 받침 takes 로)", () => {
    expect(withRo("수령")).toBe("수령으로");
    expect(withRo("이용 완료")).toBe("이용 완료로");
    expect(withRo("서울")).toBe("서울로");
    expect(withRo("번역 초안")).toBe("번역 초안으로");
    expect(withRo("검수 완료")).toBe("검수 완료로");
    expect(ro("연락")).toBe("으로");
    expect(ro("계약")).toBe("으로");
    expect(ro("신규")).toBe("로");
    expect(ro("종료")).toBe("로");
  });
  it("digits, quotes, Latin", () => {
    expect(ro("1")).toBe("로"); // 일
    expect(ro("3")).toBe("으로"); // 삼
    expect(ro("'연락'")).toBe("으로");
    expect(ro("ABC")).toBe("로");
    expect(finalJong("")).toBe(0);
  });
  it("을/를, 이/가", () => {
    expect(eulReul("중개사무소")).toBe("를");
    expect(eulReul("QR 매장")).toBe("을");
    expect(iGa("여행사")).toBe("가");
    expect(iGa("제휴 상점")).toBe("이");
  });
});
