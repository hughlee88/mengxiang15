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
    expect(c.incentive).toEqual({ consultAmount: n(10000), minGuaranteeAmount: n(10000), payConsultOnlyCases: true, partyTypeId: "pt_store" });
    expect(c.rounding).toEqual({ mode: "FLOOR", unit: 1 });
    expect(c.remainderPartyTypeId).toBe("pt_platform");
    expect(c.rentFormula).toEqual({ monthlyMultiplier: 100, fallbackMultiplier: 70, fallbackThreshold: n(50_000_000) });
  });

  it("(4) version rows are immutable (UPDATE / DELETE rejected by trigger)", async () => {
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_split_rules SET ratio_bp = 5000 WHERE id = 'fsr_1_lt_broker'`))).toBe("IMMUTABLE_VERSION");
    expect(await code(db.$executeRawUnsafe(`DELETE FROM fee_split_rules WHERE id = 'fsr_1_lt_broker'`))).toBe("IMMUTABLE_VERSION");
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_rule_versions SET incentive_consult_amount = 1 WHERE id = 'frv_1'`))).toBe("IMMUTABLE_VERSION");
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
    // NOTE (finding): history rows have no immutability trigger — this UPDATE succeeds
    const updated = await db.$executeRawUnsafe(`UPDATE contract_override_history SET reason = 'tampered' WHERE contract_id = '${c.contract.id}'`);
    expect(updated).toBe(1);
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
    // non-snapshot columns stay editable (refund etc.)
    await db.order.update({ where: { id: order.id }, data: { refundAmount: n(1000) } });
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

  it("FINDING: lowering a product price below an existing FIXED row breaks the fee-split GET", async () => {
    // current version (from the previous test) = platform FIXED 5,000. Price drops to 4,000.
    await db.shopItem.update({ where: { id: "seed_shop_1" }, data: { price: n(4000) } });
    const r = await code(productSplitOverview(db, admin, "SHOP_ITEM", "seed_shop_1"));
    await db.shopItem.update({ where: { id: "seed_shop_1" }, data: { price: n(120_000) } });
    expect(r).toBe("FEE_SPLIT_EXCEEDS"); // documents the defect: read path re-validates against the current price
  });
  it("FINDING: a template FIXED row larger than a new product's price blocks product fee-split init", async () => {
    const { initProductFeeSplitFromTemplate } = await import("@/server/settlement/product-fee-splits");
    await putTemplate(db, "SHOP", { rows: [{ partyTypeId: "pt_platform", mode: "FIXED", amountWon: 200_000 }], reason: "audit fixed tpl" }, admin);
    const id = `audit_item_${tag}`;
    await db.shopItem.create({ data: { id, cat: "living" as never, cond: "USED" as never, price: n(50_000), sellerType: "SELLER", sellerId: seller.id, createdBy: admin.id } });
    const r = await code(db.$transaction((tx) => initProductFeeSplitFromTemplate(tx as never, "SHOP_ITEM", id, admin)));
    await putTemplate(db, "SHOP", { rows: [{ partyTypeId: "pt_platform", mode: "PCT", valueBp: 1000 }, { partyTypeId: "pt_store", mode: "PCT", valueBp: 0 }], reason: "audit restore" }, admin);
    expect(r).toBe("FEE_SPLIT_EXCEEDS");
  });

  it("deactivating a party type used by current rules → warning; backdated effectiveFrom is accepted (no guard)", async () => {
    const r = await patchPartyType(db, "pt_interpreter", { active: false }, admin);
    expect(r.warnings).toContain("PARTY_TYPE_IN_CURRENT_RULES");
    // the current rules now reference an inactive type → any derive (even unrelated edits) is rejected until fixed
    expect(await code(deriveFeeRuleVersion(db, (c) => c, admin, { reason: "audit no-op" }))).toBe("PARTY_TYPE_INACTIVE");
    await patchPartyType(db, "pt_interpreter", { active: true }, admin);
    const back = await deriveFeeRuleVersion(db, (c) => c, admin, { reason: "audit backdate", effectiveFrom: new Date("2026-06-01T00:00:00Z") });
    expect(back.effectiveFrom).toBe("2026-06-01T00:00:00.000Z");
  });
});

