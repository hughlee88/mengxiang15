import { describe, expect, it } from "vitest";
import { checkMediaSlot, checkSize, checkVideoDuration } from "@/server/media/rules";
import { sniff } from "@/server/media/sniff";
import { mediaCategoriesFor, MEDIA_CATEGORIES } from "@/lib/listing-fields";
import { ApiError } from "@/server/errors";

const code = (fn: () => unknown) => {
  try {
    fn();
    return null;
  } catch (e) {
    return (e as ApiError).code;
  }
};

describe("media categories (HANDOFF 3.5 / demo catsFor)", () => {
  it("max counts", () => {
    expect(MEDIA_CATEGORIES.main.max).toBe(1);
    expect(MEDIA_CATEGORIES.extra.max).toBe(2);
    expect(MEDIA_CATEGORIES.room.max).toBe(5);
    expect(MEDIA_CATEGORIES.items.max).toBe(10);
    expect(MEDIA_CATEGORIES.defects.max).toBe(10);
  });
  it("land uses video + 현장 사진 + 2 maps only; rent has no maps", () => {
    expect(mediaCategoriesFor({ sec: "estate", ptype: "land" })).toEqual(["main", "extra", "exterior", "mapWide", "mapDetail"]);
    expect(mediaCategoriesFor({ sec: "rent" })).not.toContain("mapWide");
    expect(mediaCategoriesFor({ sec: "estate", ptype: "apt" })).toContain("mapWide");
    expect(mediaCategoriesFor({ sec: "estate", ptype: "apt" })).not.toContain("mapDetail");
  });
  it("slot checks", () => {
    const rent = { sec: "rent" as const, ptype: null };
    const land = { sec: "estate" as const, ptype: "land" as const };
    expect(code(() => checkMediaSlot(rent, "room", "photo", 4))).toBeNull();
    expect(code(() => checkMediaSlot(rent, "room", "photo", 5))).toBe("CATEGORY_FULL");
    expect(code(() => checkMediaSlot(rent, "main", "photo", 0))).toBe("WRONG_MEDIA_KIND");
    expect(code(() => checkMediaSlot(rent, "mapWide", "photo", 0))).toBe("CATEGORY_NOT_ALLOWED");
    expect(code(() => checkMediaSlot(land, "room", "photo", 0))).toBe("CATEGORY_NOT_ALLOWED");
    expect(code(() => checkMediaSlot(land, "mapDetail", "photo", 0))).toBeNull();
  });
  it("size limits", () => {
    expect(code(() => checkSize("photo", 0))).toBe("EMPTY_FILE");
    expect(code(() => checkSize("photo", 16 * 1024 * 1024))).toBe("FILE_TOO_LARGE");
    expect(code(() => checkSize("video", 50 * 1024 * 1024))).toBeNull();
  });
  it("video > max seconds is rejected unless trim is accepted", () => {
    expect(checkVideoDuration(39.9, 40, false)).toBeNull();
    expect(checkVideoDuration(40, 40, false)).toBeNull();
    expect(checkVideoDuration(null, 40, false)).toBeNull();
    expect(code(() => checkVideoDuration(41.2, 40, false))).toBe("VIDEO_TOO_LONG");
    expect(checkVideoDuration(41.2, 40, true)).toBe("needs_trim");
  });
});

describe("magic-byte sniffing", () => {
  const pad = (b: number[]) => new Uint8Array([...b, ...new Array(16).fill(0)]);
  const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
  it("detects types and ignores the claimed MIME", () => {
    expect(sniff(pad([0xff, 0xd8, 0xff, 0xe0]))?.mime).toBe("image/jpeg");
    expect(sniff(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.mime).toBe("image/png");
    expect(sniff(pad([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP")]))?.mime).toBe("image/webp");
    expect(sniff(pad([0, 0, 0, 0x18, ...ascii("ftypisom")]))?.mime).toBe("video/mp4");
    expect(sniff(pad([0, 0, 0, 0x14, ...ascii("ftypqt  ")]))?.mime).toBe("video/quicktime");
    expect(sniff(pad([0x1a, 0x45, 0xdf, 0xa3]))?.mime).toBe("video/webm");
  });
  it("rejects HEIC, scripts, short buffers", () => {
    expect(sniff(pad([0, 0, 0, 0x18, ...ascii("ftypheic")]))).toBeNull();
    expect(sniff(pad(ascii("<script>alert(1)</script>")))).toBeNull();
    expect(sniff(new Uint8Array([0xff, 0xd8]))).toBeNull();
  });
});
