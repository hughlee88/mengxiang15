import { afterEach, describe, expect, it, vi } from "vitest";
import { DevTranslator, getTranslator, NoopTranslator, setTranslator } from "@/server/translate";
import { decideMachineWrite, flattenListingSource, flattenOfficeSource, isEmptyListingSource, listingMtSource } from "@/server/translate/plan";

describe("DevTranslator (TRANSLATOR=dev) — clearly fake, deterministic", () => {
  it("marks zh-CN with [机器翻译] and en with [MT]; empty stays empty", async () => {
    const t = new DevTranslator();
    expect(await t.translate({ texts: ["노형동 원룸", "", " "], from: "ko", to: "zh-CN" })).toEqual(["[机器翻译] 노형동 원룸", "", " "]);
    expect(await t.translate({ texts: ["노형동 원룸"], from: "ko", to: "en" })).toEqual(["[MT] 노형동 원룸"]);
  });
  it("Noop is unavailable and refuses to translate", async () => {
    const n = new NoopTranslator();
    expect(n.available).toBe(false);
    await expect(n.translate({ texts: ["a"], from: "ko", to: "en" })).rejects.toThrow();
  });
});

describe("getTranslator() from env", () => {
  afterEach(() => {
    setTranslator(null);
    vi.unstubAllEnvs();
  });
  it("unset → Noop; dev → Dev; dev in production → refused (Noop); unknown provider → Noop", () => {
    vi.stubEnv("TRANSLATOR", "");
    expect(getTranslator().available).toBe(false);
    setTranslator(null);
    vi.stubEnv("TRANSLATOR", "dev");
    expect(getTranslator().name).toBe("dev");
    setTranslator(null);
    vi.stubEnv("NODE_ENV", "production");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(getTranslator().available).toBe(false);
    setTranslator(null);
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("TRANSLATOR", "papago");
    expect(getTranslator()).toMatchObject({ available: false, name: "papago" });
    warn.mockRestore();
  });
});

describe("machine translation plan", () => {
  const listing = {
    sec: "rent" as const, ptype: null,
    legal: { addr: "제주시 노형동", mgmtItems: "수도, 인터넷", floor: "B1", moveIn: "즉시 입주", parking: null },
    est: {},
  };
  it("source = ko title/desc/tags + free-text legal values that contain Hangul (codes like B1 are not sent)", () => {
    const s = listingMtSource({ title: "원룸", desc: "조용함", tags: ["취사", " "] }, listing);
    expect(s).toEqual({ title: "원룸", desc: "조용함", tags: ["취사"], fields: { addr: "제주시 노형동", mgmtItems: "수도, 인터넷", moveIn: "즉시 입주" } });
    expect(isEmptyListingSource(listingMtSource(null, { ...listing, legal: {} }))).toBe(true);
  });
  it("flatten → one batch; rebuild maps results back by key", async () => {
    const s = listingMtSource({ title: "원룸", desc: "조용함", tags: ["취사"] }, listing);
    const f = flattenListingSource(s);
    const out = f.rebuild(await new DevTranslator().translate({ texts: f.texts, from: "ko", to: "en" }));
    expect(out.title).toBe("[MT] 원룸");
    expect(out.tags).toEqual(["[MT] 취사"]);
    expect(out.fields.addr).toBe("[MT] 제주시 노형동");
    expect(Object.keys(out.fields).sort()).toEqual(["addr", "mgmtItems", "moveIn"]);
    expect(() => f.rebuild(["x"])).toThrow();
  });
  it("office: only Hangul values are translated; others copied", () => {
    const f = flattenOfficeSource({ name: "드림 공인중개사", addr: "Jeju 1", brokerName: "김예시" });
    expect(f.texts).toEqual(["드림 공인중개사", "김예시"]);
    expect(f.rebuild(["N", "B"])).toEqual({ name: "N", addr: "Jeju 1", brokerName: "B" });
  });
  it("machine output never replaces human / reviewed / published text", () => {
    expect(decideMachineWrite(null)).toBe("create");
    expect(decideMachineWrite({ source: "machine", reviewStatus: "draft" })).toBe("overwrite");
    expect(decideMachineWrite({ source: "machine", reviewStatus: "reviewed" })).toBe("suggest");
    expect(decideMachineWrite({ source: "machine", reviewStatus: "published" })).toBe("suggest");
    expect(decideMachineWrite({ source: "human", reviewStatus: "draft" })).toBe("suggest");
    expect(decideMachineWrite({ source: "human", reviewStatus: "published" })).toBe("suggest");
  });
});
