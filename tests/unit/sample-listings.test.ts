import { describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import { validateManifest } from "@/server/ops/sample-listings";

const base = () => ({
  listings: [
    {
      key: "a1", sec: "rent", area: "nohyeong",
      ko: { title: "[샘플] 테스트", desc: "", tags: [] }, zh: { title: "【样例】测试", desc: "", tags: [] },
      legal: { deposit: 2000000, rent: 600000, rooms: 1, approvalDate: "2015-06-30", objType: "MULTI_HOUSEHOLD" },
      media: [{ cat: "main", file: "v.mp4" }, { cat: "room", file: "r.jpg" }],
    },
  ],
});
const codeOf = (m: unknown) => {
  try {
    validateManifest(m);
    return null;
  } catch (e) {
    return e instanceof ApiError ? e.message : String(e);
  }
};

describe("sample listings manifest", () => {
  it("accepts a valid manifest", () => {
    expect(codeOf(base())).toBeNull();
  });
  it("requires the [샘플] / 【样例】 markers in titles", () => {
    const m = base();
    m.listings[0].ko.title = "테스트";
    expect(codeOf(m)).toMatch(/샘플/);
  });
  it("rejects unknown media slots, wrong file kinds, too many files and path traversal", () => {
    const m1 = base(); (m1.listings[0].media as { cat: string; file: string }[]).push({ cat: "garage", file: "x.jpg" });
    expect(codeOf(m1)).toMatch(/알 수 없는 사진 칸/);
    const m2 = base(); m2.listings[0].media[0] = { cat: "main", file: "v.jpg" };
    expect(codeOf(m2)).toMatch(/맞지 않는 파일/);
    const m3 = base(); m3.listings[0].media.push({ cat: "main", file: "w.mp4" });
    expect(codeOf(m3)).toMatch(/최대 1개/);
    const m4 = base(); m4.listings[0].media[1] = { cat: "room", file: "../etc/passwd.jpg" };
    expect(codeOf(m4)).toMatch(/경로/);
  });
  it("accepts an optional ref: true (참고 이미지) and rejects non-boolean ref", () => {
    const m1 = base(); (m1.listings[0].media[1] as { ref?: unknown }).ref = true;
    expect(codeOf(m1)).toBeNull();
    expect(validateManifest(m1).listings[0]!.media[1]!.ref).toBe(true);
    const m2 = base(); (m2.listings[0].media[1] as { ref?: unknown }).ref = "yes";
    expect(codeOf(m2)).toMatch(/ref/);
  });
  it("rejects unknown legal fields and bad keys", () => {
    const m1 = base(); (m1.listings[0].legal as Record<string, unknown>).owner = "x";
    expect(codeOf(m1)).toMatch(/알 수 없는 항목/);
    const m2 = base(); m2.listings[0].key = "a b";
    expect(codeOf(m2)).toMatch(/key/);
  });
});
