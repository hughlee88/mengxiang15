import { describe, expect, it } from "vitest";
import { EXTERNAL_LINK_MAX, externalLinkHost, normalizeExternalLink, safeExternalHref } from "@/lib/external-link";
import { zExternalLink } from "@/server/listings/validate";
import { forbiddenListingFields } from "@/server/rbac/fields";
import { statusAfterEdit } from "@/server/listings/status";

describe("normalizeExternalLink", () => {
  it.each([
    ["https://example.com", "https://example.com/"],
    ["  http://example.com/promo?a=1#top  ", "http://example.com/promo?a=1#top"],
    ["HTTPS://WWW.Example.COM/Path", "https://www.example.com/Path"],
    ["https://shop.example.co.kr:8443/x", "https://shop.example.co.kr:8443/x"],
    ["https://例子.中国/页面", "https://xn--fsqu00a.xn--fiqs8s/%E9%A1%B5%E9%9D%A2"],
    ["https://203.0.113.7/", "https://203.0.113.7/"],
  ])("accepts %j", (input, out) => {
    expect(normalizeExternalLink(input)).toEqual({ ok: true, value: out });
  });

  it.each([null, undefined, "", "   ", "\n\t"])("empty %j → null", (input) => {
    expect(normalizeExternalLink(input)).toEqual({ ok: true, value: null });
  });

  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "mailto:a@example.com",
    "ftp://example.com/",
    "//example.com/path",
    "example.com",
    "www.example.com",
    "http:example.com",
    "https:/example.com",
    "https:///example.com",
    "https:\\\\example.com",
    "https://user:pass@example.com/",
    "https://user@example.com/",
    "https://exa mple.com/",
    "https://example.com/a b",
    "https://example.com/\u0000",
    "https://example.com/\u200b",
    "https://example.com/\u202e",
    "https://localhost/",
    "https://intranet/",
    "https://",
    "https://.com/",
    "https://example.123/",
    "https://" + "a".repeat(EXTERNAL_LINK_MAX) + ".com",
  ])("rejects %j with a Korean message", (input) => {
    const r = normalizeExternalLink(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/[가-힣]/);
  });

  it("rejects non-strings", () => {
    expect(normalizeExternalLink(42).ok).toBe(false);
    expect(normalizeExternalLink({ href: "https://example.com" }).ok).toBe(false);
  });

  it("enforces the max length on the normalized href too", () => {
    const ok = "https://example.com/" + "a".repeat(EXTERNAL_LINK_MAX - 20);
    expect(ok.length).toBe(EXTERNAL_LINK_MAX);
    expect(normalizeExternalLink(ok)).toEqual({ ok: true, value: ok });
    // a non-ASCII path grows when percent-encoded → over the limit after normalization
    expect(normalizeExternalLink("https://example.com/" + "页".repeat(200)).ok).toBe(false);
  });

  it("safeExternalHref / externalLinkHost", () => {
    expect(safeExternalHref("javascript:alert(1)")).toBeNull();
    expect(safeExternalHref(null)).toBeNull();
    expect(safeExternalHref("https://example.com/x")).toBe("https://example.com/x");
    expect(externalLinkHost("https://www.example.com/a?b")).toBe("example.com");
    expect(externalLinkHost("https://shop.example.com:8443/")).toBe("shop.example.com");
    expect(externalLinkHost("not a url")).toBe("");
  });
});

describe("zExternalLink", () => {
  it("normalizes and reports the Korean error", () => {
    expect(zExternalLink.parse(" https://example.com ")).toBe("https://example.com/");
    expect(zExternalLink.parse("")).toBeNull();
    const r = zExternalLink.safeParse("javascript:alert(1)");
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toMatch(/https:\/\//);
  });
});

describe("listing link permissions / re-approval", () => {
  it("ADMIN and BROKER may edit linkUrl; others may not", () => {
    expect(forbiddenListingFields("BROKER", { linkUrl: "https://example.com" })).toEqual([]);
    expect(forbiddenListingFields("ADMIN", { linkUrl: null })).toEqual([]);
    expect(forbiddenListingFields("INTERPRETER", { linkUrl: "https://example.com" })).toEqual(["linkUrl"]);
  });
  it("a broker link change on a published listing needs re-approval (ADMIN edit does not)", () => {
    expect(statusAfterEdit("BROKER", "approved", ["link"])).toBe("pending");
    expect(statusAfterEdit("ADMIN", "approved", ["link"])).toBe("approved");
    expect(statusAfterEdit("BROKER", "draft", ["link"])).toBe("draft");
  });
});
