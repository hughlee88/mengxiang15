import { describe, expect, it } from "vitest";
import { customerTags, HIDDEN_CUSTOMER_TAGS, isHiddenCustomerTag } from "@/lib/customer-tags";
import { pickPublicText } from "@/server/listings/serialize";

describe("customer tag denylist", () => {
  it("contains the sample markers", () => {
    for (const w of ["샘플", "样例", "sample"]) expect(HIDDEN_CUSTOMER_TAGS).toContain(w);
  });
  it("hides denylisted tags case-insensitively, with brackets / spaces", () => {
    for (const t of ["샘플", "[샘플]", "【样例】", "Sample", " SAMPLE ", "#sample", "", "  "]) expect(isHiddenCustomerTag(t), t).toBe(true);
    for (const t of ["可做饭", "샘플하우스 근처", "samples of furniture", "南向"]) expect(isHiddenCustomerTag(t), t).toBe(false);
  });
  it("customerTags drops hidden and duplicate tags, keeps order", () => {
    expect(customerTags(["샘플", "취사 가능", "Sample", "세탁기", "취사 가능", "样例"])).toEqual(["취사 가능", "세탁기"]);
  });
  it("is applied to the public text (feed and detail share it)", () => {
    const t = pickPublicText([{ lang: "zh_CN", title: "老衡洞 单间", desc: "", tags: ["【样例】", "可做饭", "sample"], reviewStatus: "published" }], "zh-CN");
    expect(t?.tags).toEqual(["可做饭"]);
  });
});
