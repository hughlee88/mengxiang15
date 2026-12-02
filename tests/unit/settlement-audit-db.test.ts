/**
 * Settlement audit (2026-12-01) — DB integration against a THROWAWAY database that has had
 * `prisma migrate deploy` + `prisma db seed`. Skipped unless M15_AUDIT_DATABASE_URL is set:
 *   M15_AUDIT_DATABASE_URL=postgresql://…/m15_audit_xxx npx vitest run tests/unit/settlement-audit-db.test.ts
 * Never point it at a real database: it creates versions, contracts, orders and party types.
 * NOT idempotent: run against a freshly migrated + seeded database each time.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient, Prisma } from "@/server/db/generated/client";
import { ApiError } from "@/server/errors";
import { splitAmount } from "@/server/settlement/split";
import { createFeeRuleVersion, deriveFeeRuleVersion, getFeeRuleVersionAt, versionToContent } from "@/server/settlement/fee-rules";
import { createPartyType, patchPartyType } from "@/server/settlement/party-types";
import { createContract, setContractOverride } from "@/server/settlement/contracts";
import { buildProductFeeSplitSnapshot, getProductSplitAt, productSplitOverview, putProductSplit, putTemplate } from "@/server/settlement/product-fee-splits";

const URL = process.env.M15_AUDIT_DATABASE_URL;
const d = URL ? describe : describe.skip;
const n = (x: number) => BigInt(x);
const tag = Date.now().toString(36);

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    if (e instanceof Error) return /IMMUTABLE_\w+/.exec(e.message)?.[0] ?? e.constructor.name + ":" + e.message.slice(0, 120);
    throw e;
  }
}

d("settlement audit — DB", () => {
  let db: PrismaClient;
  let admin: { id: string; role: "ADMIN" };
  let seller: { id: string; role: "SELLER" };

  async function newInquiry() {
    return db.inquiry.create({ data: { kind: "RENT" as never, wechatId: `wx_${tag}_${Math.random()}`, name: "audit", consentAt: new Date(), consentVersion: "v1" } });
  }

  beforeAll(async () => {
    db = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL! }) });
    const a = await db.user.findFirstOrThrow({ where: { role: "ADMIN" } });
    admin = { id: a.id, role: "ADMIN" };
    const s = await db.user.findUniqueOrThrow({ where: { email: "seller1@m15.local" } });
    seller = { id: s.id, role: "SELLER" };
  });
  afterAll(async () => db?.$disconnect());

  it("(2) seeded current version = HANDOFF initial values", async () => {
    const v = (await getFeeRuleVersionAt(db))!;
    const c = versionToContent(v);
    const pick = (k: string, s: string) => Object.fromEntries(c.splits.filter((x) => x.dealKind === k && x.payerSide === s).map((x) => [x.partyTypeId, x.ratioBp]));
    expect(pick("LEASE", "TENANT")).toEqual({ pt_broker: 4000, pt_platform: 4000, pt_store: 600, pt_interpreter: 1400 });
    expect(pick("LEASE", "LANDLORD")).toEqual({ pt_broker: 6000, pt_platform: 4000 });
    expect(c.splits.filter((x) => x.dealKind === "SALE")).toEqual([]);
    // QR store consult advance / minimum guarantee removed (2026-12-01): no incentive block, no incentive columns
    expect(c).not.toHaveProperty("incentive");
    expect(Object.keys(v).filter((k) => k.toLowerCase().includes("incentive"))).toEqual([]);
    expect(c.rounding).toEqual({ mode: "FLOOR", unit: 1 });
    expect(c.remainderPartyTypeId).toBe("pt_platform");
    // W4 (2026-12-05 owner data, migration w4_settlement_engine): 연세 divisor 12 + owner rate sheet as the version in force
    expect(c.rentFormula).toEqual({ monthlyMultiplier: 100, fallbackMultiplier: 70, fallbackThreshold: n(50_000_000), annualRentDivisor: 12 });
  });

  it("(4) version rows are immutable (UPDATE / DELETE rejected by trigger)", async () => {
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_split_rules SET ratio_bp = 5000 WHERE id = 'fsr_1_lt_broker'`))).toBe("IMMUTABLE_VERSION");
    expect(await code(db.$executeRawUnsafe(`DELETE FROM fee_split_rules WHERE id = 'fsr_1_lt_broker'`))).toBe("IMMUTABLE_VERSION");
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_rule_versions SET rounding_unit = 10 WHERE id = 'frv_1'`))).toBe("IMMUTABLE_VERSION");
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_brackets SET rate_bp = 1 WHERE version_id = 'frv_1'`))).toBe("IMMUTABLE_VERSION");
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_split_template_rows SET value_bp = 1 WHERE id = 'fstr_shop_1_platform'`))).toBe("IMMUTABLE_VERSION");
    expect(await code(db.$executeRawUnsafe(`UPDATE product_fee_split_rows SET value_bp = 1`))).toBe("IMMUTABLE_VERSION");
  });

  it("(3)(4) new party type + new version; old contract snapshot unchanged; new contract gets v_new; snapshot frozen", async () => {
    const before = await createContract(db as never, { inquiryId: (await newInquiry()).id, dealKind: "LEASE", deposit: n(10_000_000), monthlyRent: n(650_000) }, admin);
    const snap1 = JSON.stringify(before.contract.feeRuleSnapshot);

    const ref = await createPartyType(db, { code: `REF_${tag.toUpperCase()}`, nameKo: "추천인", resolver: "MANUAL" }, admin);
    const v2 = await deriveFeeRuleVersion(
      db,
      (c) => ({
        ...c,
        splits: c.splits.map((s) => (s.payerSide === "TENANT" && s.partyTypeId === "pt_platform" ? { ...s, ratioBp: 3500 } : s)).concat([{ dealKind: "LEASE", payerSide: "TENANT", partyTypeId: ref.id, ratioBp: 500 }]),
      }),
      admin,
      { reason: "audit: 추천인 5% 추가" },
    );
    expect(v2.warnings).toContain("SALE_RULES_MISSING");

    const c1 = await db.contract.findUniqueOrThrow({ where: { id: before.contract.id } });
    expect(JSON.stringify(c1.feeRuleSnapshot)).toBe(snap1);

    const after = await createContract(db as never, { inquiryId: (await newInquiry()).id, dealKind: "LEASE" }, admin);
    const s2 = after.contract.feeRuleSnapshot as { version: number; splits: { payerSide: string; partyTypeId: string; ratioBp: number }[] };
    expect(s2.version).toBe(v2.version);
    const tenantRows = s2.splits.filter((s) => s.payerSide === "TENANT");
    const out = splitAmount(n(300_000), tenantRows, { mode: "FLOOR", unit: 1 }, "pt_platform");
    expect(out.find((r) => r.partyTypeId === ref.id)!.amount).toBe(n(15_000));
    // old contract still computes 120,000 for the platform
    const s1 = c1.feeRuleSnapshot as typeof s2;
    expect(splitAmount(n(300_000), s1.splits.filter((s) => s.payerSide === "TENANT"), { mode: "FLOOR", unit: 1 }, "pt_platform").find((r) => r.partyTypeId === "pt_platform")!.amount).toBe(n(120_000));

    // rename after the fact → old snapshot keeps its own copy
    await patchPartyType(db, ref.id, { nameKo: "추천인(변경)" }, admin);
    const c2 = await db.contract.findUniqueOrThrow({ where: { id: after.contract.id } });
    expect((c2.feeRuleSnapshot as { partyTypes: Record<string, { nameKo: string }> }).partyTypes[ref.id]!.nameKo).toBe("추천인");

    // snapshot cannot be changed
    expect(await code(db.contract.update({ where: { id: c1.id }, data: { feeRuleSnapshot: { hacked: true } } }))).toBe("IMMUTABLE_SNAPSHOT");
    expect(await code(db.contract.update({ where: { id: c1.id }, data: { feeRuleVersionId: v2.id } }))).toBe("IMMUTABLE_SNAPSHOT");
  });

  it("(5) sum ≠ 100% rejected; inactive party rejected in new rules; SALE warning", async () => {
    const r1 = await code(deriveFeeRuleVersion(db, (c) => ({ ...c, splits: c.splits.map((s) => (s.partyTypeId === "pt_broker" && s.payerSide === "LANDLORD" ? { ...s, ratioBp: 5999 } : s)) }), admin, { reason: "audit bad sum" }));
    expect(r1).toBe("SPLIT_SUM_INVALID");
    const tmp = await createPartyType(db, { code: `TMP_${tag.toUpperCase()}`, nameKo: "임시", resolver: "MANUAL", active: false }, admin);
    const r2 = await code(deriveFeeRuleVersion(db, (c) => ({ ...c, splits: c.splits.map((s) => s).concat([{ dealKind: "SALE", payerSide: "BUYER", partyTypeId: tmp.id, ratioBp: 10000 }]) }), admin, { reason: "audit inactive" }));
    expect(r2).toBe("PARTY_TYPE_INACTIVE");
    const r3 = await code(createFeeRuleVersion(db, { ...versionToContent((await getFeeRuleVersionAt(db))!) }, admin, { reason: "  " }));
    expect(r3).toBe("REASON_REQUIRED");
  });

  it("(4) contract override: reason required, history row written", async () => {
    const c = (await createContract(db as never, { inquiryId: (await newInquiry()).id, dealKind: "SALE", contractAmount: n(500_000_000) }, admin));
    expect(c.warnings).toContain("SALE_RULES_MISSING");
    const body = { splits: [{ payerSide: "BUYER", partyTypeId: "pt_broker", ratioBp: 7000 }, { payerSide: "BUYER", partyTypeId: "pt_platform", ratioBp: 3000 }], feeAmounts: { BUYER: 2_000_000 } };
    expect(await code(setContractOverride(db, c.contract.id, body, "", admin))).toBe("OVERRIDE_REASON_REQUIRED");
    expect(await code(setContractOverride(db, c.contract.id, { ...body, splits: [{ payerSide: "BUYER", partyTypeId: "pt_broker", ratioBp: 7000 }] }, "협의", admin))).toBe("SPLIT_SUM_INVALID");
    expect(await code(setContractOverride(db, c.contract.id, { ...body, splits: [{ payerSide: "TENANT", partyTypeId: "pt_broker", ratioBp: 10000 }] }, "협의", admin))).toBe("SPLIT_SIDE_INVALID");
    await setContractOverride(db, c.contract.id, body, "매매 건별 협의", admin);
    const hist = await db.contractOverrideHistory.findMany({ where: { contractId: c.contract.id } });
    expect(hist).toHaveLength(1);
    expect(hist[0]!.reason).toBe("매매 건별 협의");
    // flipped after fix F2: history is append-only (trigger rejects UPDATE / DELETE)
    expect(await code(db.$executeRawUnsafe(`UPDATE contract_override_history SET reason = 'tampered' WHERE contract_id = '${c.contract.id}'`))).toBe("IMMUTABLE_HISTORY");
    expect(await code(db.$executeRawUnsafe(`DELETE FROM contract_override_history WHERE contract_id = '${c.contract.id}'`))).toBe("IMMUTABLE_HISTORY");
    expect(await code(db.contractOverrideHistory.update({ where: { id: hist[0]!.id }, data: { reason: "tampered" } }))).toBe("IMMUTABLE_HISTORY");
    // a second override still appends
    await setContractOverride(db, c.contract.id, null, "협의 철회", admin);
    const hist2 = await db.contractOverrideHistory.findMany({ where: { contractId: c.contract.id }, orderBy: { at: "asc" } });
    expect(hist2.map((h) => h.reason)).toEqual(["매매 건별 협의", "협의 철회"]);
  });

  it("(5)(3) product split: FIXED > price / PCT > 100% rejected; FIXED mode OK; new version leaves old order snapshot", async () => {
    const owner = { t: "SHOP_ITEM" as const, id: "seed_shop_1" }; // price 120,000
    const put = (rows: unknown[]) => putProductSplit(db, admin, owner.t, owner.id, { rows, reason: "audit" });
    expect(await code(put([{ partyTypeId: "pt_platform", mode: "FIXED", amountWon: 120_001 }]))).toBe("FEE_SPLIT_EXCEEDS");
    expect(await code(put([{ partyTypeId: "pt_platform", mode: "PCT", valueBp: 6000 }, { partyTypeId: "pt_store", mode: "PCT", valueBp: 4001 }]))).toBe("FEE_SPLIT_EXCEEDS");
    expect(await code(put([{ partyTypeId: "pt_supplier", mode: "PCT", valueBp: 1000 }]))).toBe("SUPPLIER_ROW_NOT_ALLOWED");

    // an order under the CURRENT (template-copied, 10%) version
    const v1 = (await getProductSplitAt(db, owner.t, owner.id))!;
    const snap = await buildProductFeeSplitSnapshot(db, v1, 1000);
    const order = await db.order.create({
      data: {
        kind: "SHOP" as never, category: "LIVING" as never, itemId: owner.id, sellerType: "SELLER", sellerId: seller.id, unitPrice: n(120_000), amount: n(120_000),
        feeSplitVersionId: v1.id, feeSplitSnapshot: snap as Prisma.InputJsonValue,
      },
    }).catch((e: Error) => e);
    const out = await put([{ partyTypeId: "pt_platform", mode: "FIXED", amountWon: 5000 }]);
    expect(out.supplierRemainder.amountAtPrice).toBe(115_000);
    if (order instanceof Error) {
      // enum names differ → report, but still verify the trigger with raw SQL is not possible without a row
      throw new Error("order insert failed: " + order.message.slice(0, 300));
    }
    const o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect((o.feeSplitSnapshot as { rows: { valueBp: number }[] }).rows[0]!.valueBp).toBe(1000);
    expect(await code(db.order.update({ where: { id: order.id }, data: { feeSplitSnapshot: {} } }))).toBe("IMMUTABLE_SNAPSHOT");
    expect(await code(db.order.update({ where: { id: order.id }, data: { feeSplitVersionId: (await getProductSplitAt(db, owner.t, owner.id))!.id } }))).toBe("IMMUTABLE_SNAPSHOT");
    // non-snapshot columns stay editable (memo, status / payment fields …; refund_amount ≤ paid_amount is a CHECK since W4 commerce)
    await db.order.update({ where: { id: order.id }, data: { memo: "audit" } });
  });

  it("(8) RBAC: STORE forbidden; owning SELLER read-only (no accounts / versions); other seller 404; SELLER cannot write", async () => {
    const store = await db.user.findFirstOrThrow({ where: { role: "STORE" } });
    expect(await code(productSplitOverview(db, { id: store.id, role: "STORE", storeId: store.storeId }, "SHOP_ITEM", "seed_shop_1"))).toBe("FORBIDDEN");
    const view = await productSplitOverview(db, seller, "SHOP_ITEM", "seed_shop_1");
    expect(view).not.toHaveProperty("versions");
    expect(view.current!.rows.every((r) => !("accountId" in r) && !("accountKind" in r))).toBe(true);
    expect(await code(productSplitOverview(db, { id: "someone_else", role: "SELLER" }, "SHOP_ITEM", "seed_shop_1"))).toBe("NOT_FOUND");
    expect(await code(putProductSplit(db, seller, "SHOP_ITEM", "seed_shop_1", { rows: [], reason: "x" }))).toBe("FORBIDDEN");
    expect(await code(putTemplate(db, "SHOP", { rows: [], reason: "x" }, seller))).toBe("FORBIDDEN");
  });

  it("F1 fixed: lowering a product price below an existing FIXED row → GET returns the stored version + warning", async () => {
    // current version (from the previous test) = platform FIXED 5,000. Price drops to 4,000.
    const { checkProductFeeSplitAgainstPrice } = await import("@/server/settlement/product-fee-splits");
    const pre = await checkProductFeeSplitAgainstPrice(db, "SHOP_ITEM", "seed_shop_1", n(4000));
    expect(pre.warnings).toEqual(["FEE_SPLIT_EXCEEDS_PRICE"]);
    expect((await checkProductFeeSplitAgainstPrice(db, "SHOP_ITEM", "seed_shop_1", n(5000))).warnings).toEqual([]);
    await db.shopItem.update({ where: { id: "seed_shop_1" }, data: { price: n(4000) } });
    try {
      const view = await productSplitOverview(db, admin, "SHOP_ITEM", "seed_shop_1");
      expect(view.warnings).toEqual(["FEE_SPLIT_EXCEEDS_PRICE"]);
      expect(view.current!.warnings).toEqual(["FEE_SPLIT_EXCEEDS_PRICE"]);
      expect(view.current!.rows).toMatchObject([{ partyTypeId: "pt_platform", mode: "FIXED", amountWon: 5000 }]);
      expect(view.current!.supplierRemainder).toMatchObject({ fixedTotal: 5000, amountAtPrice: 0, exceedsPrice: true });
      // owning seller's read-only view does not break either
      expect((await productSplitOverview(db, seller, "SHOP_ITEM", "seed_shop_1")).warnings).toEqual(["FEE_SPLIT_EXCEEDS_PRICE"]);
      // validation stays on write
      expect(await code(putProductSplit(db, admin, "SHOP_ITEM", "seed_shop_1", { rows: [{ partyTypeId: "pt_platform", mode: "FIXED", amountWon: 5000 }], reason: "audit" }))).toBe("FEE_SPLIT_EXCEEDS");
    } finally {
      await db.shopItem.update({ where: { id: "seed_shop_1" }, data: { price: n(120_000) } });
    }
    expect((await productSplitOverview(db, admin, "SHOP_ITEM", "seed_shop_1")).warnings).toEqual([]);
  });
  it("W2 fixed: a template FIXED row larger than a new product's price is copied as-is with a warning", async () => {
    const { initProductFeeSplitFromTemplate } = await import("@/server/settlement/product-fee-splits");
    await putTemplate(db, "SHOP", { rows: [{ partyTypeId: "pt_platform", mode: "FIXED", amountWon: 200_000 }], reason: "audit fixed tpl" }, admin);
    const id = `audit_item_${tag}`;
    await db.shopItem.create({ data: { id, cat: "living" as never, cond: "USED" as never, price: n(50_000), sellerType: "SELLER", sellerId: seller.id, createdBy: admin.id } });
    const r = await db.$transaction((tx) => initProductFeeSplitFromTemplate(tx as never, "SHOP_ITEM", id, admin)).catch((e: Error) => e);
    await putTemplate(db, "SHOP", { rows: [{ partyTypeId: "pt_platform", mode: "PCT", valueBp: 1000 }, { partyTypeId: "pt_store", mode: "PCT", valueBp: 0 }], reason: "audit restore" }, admin);
    if (r instanceof Error) throw r;
    expect(r.warnings).toEqual(["TEMPLATE_FIXED_EXCEEDS_PRICE"]);
    expect(r.version.rows.map((x) => [x.partyTypeId, x.mode, x.amountWon])).toEqual([["pt_platform", "FIXED", n(200_000)]]);
    const view = await productSplitOverview(db, admin, "SHOP_ITEM", id);
    expect(view.current!.id).toBe(r.version.id);
    expect(view.warnings).toEqual(["FEE_SPLIT_EXCEEDS_PRICE"]);
  });

  it("deactivating a party type used by current rules → warning; backdated effectiveFrom is rejected (W3 fixed)", async () => {
    const r = await patchPartyType(db, "pt_interpreter", { active: false }, admin);
    expect(r.warnings).toContain("PARTY_TYPE_IN_CURRENT_RULES");
    // the current rules now reference an inactive type → any derive (even unrelated edits) is rejected until fixed
    expect(await code(deriveFeeRuleVersion(db, (c) => c, admin, { reason: "audit no-op" }))).toBe("PARTY_TYPE_INACTIVE");
    await patchPartyType(db, "pt_interpreter", { active: true }, admin);
    // flipped after fix W3: retroactive versions are rejected (rules, templates, product splits)
    expect(await code(deriveFeeRuleVersion(db, (c) => c, admin, { reason: "audit backdate", effectiveFrom: new Date("2026-06-01T00:00:00Z") }))).toBe("EFFECTIVE_FROM_IN_PAST");
    const past = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    expect(await code(putTemplate(db, "SHOP", { rows: [{ partyTypeId: "pt_platform", mode: "PCT", valueBp: 1000 }], reason: "audit backdate", effectiveFrom: past }, admin))).toBe("EFFECTIVE_FROM_IN_PAST");
    expect(await code(putProductSplit(db, admin, "SHOP_ITEM", "seed_shop_1", { rows: [{ partyTypeId: "pt_platform", mode: "PCT", valueBp: 1000 }], reason: "audit backdate", effectiveFrom: past }))).toBe("EFFECTIVE_FROM_IN_PAST");
    // within the 5-minute tolerance and future dates are fine
    const recent = await deriveFeeRuleVersion(db, (c) => c, admin, { reason: "audit near-now", effectiveFrom: new Date(Date.now() - 60 * 1000) });
    expect(recent.version).toBeGreaterThan(0);
  });
});

