/**
 * 거래처 변경 요청 (owner decision 2026-12-13) — DB flow: partners (STORE / BROKER / AGENCY / SELLER) request changes to
 * their own business info / payout account; live data unchanged until ADMIN approves (applied through the ADMIN edit's
 * validation + apply function, audited); reject keeps it (reason shown to the partner); one PENDING per target (a new
 * submission replaces it); another partner can neither see nor touch it; partner responses never carry the full account
 * number; reads / writes of account data are PII-logged.
 * THROWAWAY database only (`prisma migrate deploy` + `prisma db seed`); skipped unless M15_TEST_DATABASE_URL is set.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";

vi.mock("next/server", async (orig) => {
  const m = await orig<typeof import("next/server")>();
  return { ...m, connection: async () => {}, after: () => {} };
});

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    if (e instanceof Error && e.name === "ZodError") return "ZOD";
    if (e instanceof Error) return e.constructor.name + ":" + e.message.slice(0, 300);
    throw e;
  }
}

const ACC1 = "110-222-333444";
const ACC2 = "3333-01-9876543";

d("거래처 변경 요청 (DB)", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let PC: typeof import("@/server/partner-changes");
  let admin: Actor, store1: Actor, store2: Actor, broker1: Actor, broker2: Actor, agency: Actor, seller: Actor, advertiser: Actor, interp: Actor;

  const u = async (email: string) => {
    const x = await db.user.findFirstOrThrow({ where: { email } });
    return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId, agencyId: x.agencyId, partnerId: x.partnerId } as Actor;
  };
  const pii = (where: object) => db.piiAccessLog.findMany({ where, orderBy: { id: "asc" } });

  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    PC = await import("@/server/partner-changes");
    admin = await u("admin@m15.local");
    store1 = await u("store1@m15.local");
    store2 = await u("store2@m15.local");
    broker1 = await u("broker1@m15.local");
    broker2 = await u("broker2@m15.local");
    agency = await u("agency1@m15.local");
    seller = await u("seller1@m15.local");
    advertiser = await u("advertiser1@m15.local");
    interp = await u("interp1@m15.local");
    await db.store.update({ where: { id: "seed_store_1" }, data: { bankName: "제주은행", bankAccount: ACC1, accountHolder: "김매장" } });
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  it("roles without a partner target are refused", async () => {
    for (const a of [admin, advertiser, interp]) expect(await code(PC.getOwnPartnerInfo(db, a))).toBe("FORBIDDEN");
    expect(await code(PC.submitOwnChange(db, admin, { changes: { name: "x" } }))).toBe("FORBIDDEN");
  });

  it("STORE: request → live unchanged, masked everywhere for the partner → replace → ADMIN reveal / approve applies", async () => {
    const before = await db.store.findUniqueOrThrow({ where: { id: "seed_store_1" } });
    const own = await PC.getOwnPartnerInfo(db, store1);
    expect(own.kind).toBe("STORE");
    expect(own.fields.find((f) => f.key === "bankAccount")?.value).toBe("****3444");
    expect(JSON.stringify(own)).not.toContain("333444");
    expect(own.pending).toBeNull();

    // platform-controlled / unknown fields → 400, nothing stored
    for (const changes of [{ status: "CLOSED" }, { code: "S9999" }, { memo: "x" }, { industry: "x" }, { name: "새 이름", nameZh: "x" }])
      expect(await code(PC.submitOwnChange(db, store1, { changes }))).toBe("ZOD");
    expect(await code(PC.submitOwnChange(db, store1, { changes: { bankAccount: "12a-34" } }))).toBe("ZOD"); // ADMIN rule (digits only)
    expect(await code(PC.submitOwnChange(db, store1, { changes: { name: before.name } }))).toBe("NO_CHANGES");
    expect(await db.partnerChangeRequest.count()).toBe(0);

    const piiBefore = (await pii({ targetType: "store", targetId: "seed_store_1" })).length;
    const r1 = await PC.submitOwnChange(db, store1, { changes: { name: "새 매장명", bankAccount: ACC2, phone: before.phone } }, "1.1.1.1");
    expect(r1.pending?.changes.map((c) => [c.key, c.before, c.after])).toEqual([["name", before.name, "새 매장명"], ["bankAccount", "****3444", "****6543"]]);
    expect(JSON.stringify(r1)).not.toContain("9876543");
    // live data unchanged
    expect(await db.store.findUniqueOrThrow({ where: { id: "seed_store_1" } })).toMatchObject({ name: before.name, bankAccount: ACC1 });
    // audit row of the request: masked proposal; own account submission PII-logged
    const aud = await db.auditLog.findFirstOrThrow({ where: { action: "partner_change.request" }, orderBy: { id: "desc" } });
    expect(JSON.stringify(aud.after)).not.toContain("9876543");
    expect(JSON.stringify(aud.after)).toContain("****6543");
    const logs = await pii({ targetType: "store", targetId: "seed_store_1", purpose: "partner.change_request.submit" });
    expect(logs).toHaveLength(1);
    expect(logs[0]!.fields).toEqual(["bankAccount"]);

    // one PENDING per target: a new submission replaces the proposal
    const r2 = await PC.submitOwnChange(db, store1, { changes: { addr: "제주시 연동 1" } });
    expect(r2.pending?.id).toBe(r1.pending?.id);
    expect(r2.pending?.changes.map((c) => c.key)).toEqual(["addr"]);
    const r3 = await PC.submitOwnChange(db, store1, { changes: { name: "새 매장명", bankAccount: ACC2 } });
    expect(await db.partnerChangeRequest.count({ where: { targetType: "STORE", targetId: "seed_store_1", status: "PENDING" } })).toBe(1);
    // the database itself refuses a second PENDING row for the same target
    const dup = await db.partnerChangeRequest.create({ data: { targetType: "STORE", targetId: "seed_store_1", proposed: {}, requestedBy: store1.id } }).then(() => null, (e: { code?: string }) => e.code);
    expect(dup).toBe("P2002");

    // another store: own data only, cannot see / cancel / decide store1's request
    const o2 = await PC.getOwnPartnerInfo(db, store2);
    expect(o2.pending).toBeNull();
    expect(JSON.stringify(o2)).not.toContain("새 매장명");
    expect(await code(PC.cancelOwnChange(db, store2))).toBe("NO_PENDING");
    expect(await code(PC.approveChange(db, store2, r3.pending!.id))).toBe("FORBIDDEN");
    expect(await code(PC.rejectChange(db, store2, r3.pending!.id, { reason: "x" }))).toBe("FORBIDDEN");
    expect(await code(PC.listChangeRequests(db, store1, {}))).toBe("FORBIDDEN");
    expect(await code(PC.revealChangeAccount(db, broker1, r3.pending!.id))).toBe("FORBIDDEN");

    // ADMIN queue: before → after, account numbers masked; list read PII-logged (non-account fields)
    const list = await PC.listChangeRequests(db, admin, { status: "PENDING" }, "2.2.2.2");
    const item = list.items.find((i) => i.id === r3.pending!.id)!;
    expect(item).toMatchObject({ targetType: "STORE", targetTitle: `S0001 ${before.name}`, hasAccountChange: true });
    expect(item.changes.find((c) => c.key === "bankAccount")).toMatchObject({ before: "****3444", after: "****6543" });
    expect(JSON.stringify(list)).not.toContain("9876543");
    expect(JSON.stringify(list)).not.toContain("333444");
    expect((await pii({ purpose: "admin.partner_changes.list", targetId: "seed_store_1" }))[0]?.fields).toEqual(["name"]);
    // full reveal: PII-logged
    const rev = await PC.revealChangeAccount(db, admin, item.id, "2.2.2.2");
    expect(rev).toMatchObject({ before: ACC1, after: ACC2 });
    expect((await pii({ purpose: "admin.partner_changes.reveal", targetId: "seed_store_1" }))[0]?.fields).toEqual(["bankName", "bankAccount", "accountHolder"]);

    // approve: applied (same audit as the ADMIN edit) + status in one go; second approve → 409
    await PC.approveChange(db, admin, item.id, "2.2.2.2");
    expect(await db.store.findUniqueOrThrow({ where: { id: "seed_store_1" } })).toMatchObject({ name: "새 매장명", bankAccount: ACC2, addr: before.addr });
    const upd = await db.auditLog.findFirstOrThrow({ where: { action: "store.update", targetId: "seed_store_1" }, orderBy: { id: "desc" } });
    expect(upd.after).toMatchObject({ name: "새 매장명", bankAccount: ACC2 });
    expect(await db.auditLog.count({ where: { action: "partner_change.approve", targetId: item.id } })).toBe(1);
    expect((await pii({ purpose: "admin.partner_changes.approve", targetId: "seed_store_1" })).length).toBe(1);
    expect(await code(PC.approveChange(db, admin, item.id))).toBe("STATUS_CHANGED");
    expect(await code(PC.rejectChange(db, admin, item.id, { reason: "늦음" }))).toBe("STATUS_CHANGED");
    const after = await PC.getOwnPartnerInfo(db, store1);
    expect(after.pending).toBeNull();
    expect(after.last).toMatchObject({ status: "APPROVED" });
    expect(after.fields.find((f) => f.key === "bankAccount")?.value).toBe("****6543");
    expect(JSON.stringify(after)).not.toContain("9876543");
    expect((await pii({ targetType: "store", targetId: "seed_store_1" })).length).toBeGreaterThan(piiBefore);
  });

  it("AGENCY: reject needs a reason, keeps live data, the partner sees the reason; cancel", async () => {
    const before = await db.agency.findUniqueOrThrow({ where: { id: "seed_agency_1" } });
    for (const changes of [{ active: false }, { linkUrl: "https://example.com" }, { nameZh: "x" }]) expect(await code(PC.submitOwnChange(db, agency, { changes }))).toBe("ZOD");
    const r = await PC.submitOwnChange(db, agency, { changes: { contactName: "박담당", bankName: "농협", bankAccount: "301-0000-1111-22", accountHolder: "예시여행" } });
    const id = r.pending!.id;
    expect(await code(PC.rejectChange(db, admin, id, { reason: "  " }))).toBe("ZOD");
    await PC.rejectChange(db, admin, id, { reason: "통장 사본과 예금주가 다릅니다." });
    expect(await db.agency.findUniqueOrThrow({ where: { id: "seed_agency_1" } })).toMatchObject({ contactName: before.contactName, bankAccount: before.bankAccount });
    const own = await PC.getOwnPartnerInfo(db, agency);
    expect(own.pending).toBeNull();
    expect(own.last).toMatchObject({ status: "REJECTED", reason: "통장 사본과 예금주가 다릅니다." });
    expect(own.last!.changes.find((c) => c.key === "bankAccount")?.after).toBe("****1122");
    expect(JSON.stringify(own)).not.toContain("0000-1111");
    expect(await db.auditLog.count({ where: { action: "partner_change.reject", targetId: id } })).toBe(1);
    // a new request after the rejection, then cancelled by the partner
    await PC.submitOwnChange(db, agency, { changes: { phone: "064-700-0000" } });
    const c = await PC.cancelOwnChange(db, agency);
    expect(c.pending).toBeNull();
    expect(c.last?.status).toBe("CANCELLED");
    expect(await code(PC.cancelOwnChange(db, agency))).toBe("NO_PENDING");
    expect((await db.agency.findUniqueOrThrow({ where: { id: "seed_agency_1" } })).phone).toBe(before.phone);
    const done = await PC.listChangeRequests(db, admin, { status: "DONE" });
    expect(done.items.filter((i) => i.targetType === "AGENCY").map((i) => i.status)).toEqual(["CANCELLED", "REJECTED"]);
  });

  it("SELLER: account rules of the ADMIN edit (계좌번호 needs 은행 + 예금주); approve writes user + seller account", async () => {
    expect(await code(PC.submitOwnChange(db, seller, { changes: { bankAccount: "1002-333-444555" } }))).toBe("ZOD");
    expect(await code(PC.submitOwnChange(db, seller, { changes: { status: "DISABLED" } }))).toBe("ZOD");
    expect(await code(PC.submitOwnChange(db, seller, { changes: { name: "" } }))).toBe("ZOD");
    const r = await PC.submitOwnChange(db, seller, { changes: { name: "판매자 새이름", bankName: "우리은행", bankAccount: "1002-333-444555", accountHolder: "판매자", bizRegNo: "123-45-67890" } });
    expect(JSON.stringify(r)).not.toContain("444555");
    expect(await db.sellerPayoutAccount.findUnique({ where: { userId: seller.id } })).toBeNull();
    expect((await pii({ purpose: "partner.change_request.submit", targetId: seller.id }))[0]).toMatchObject({ targetType: "seller_account", fields: ["bankName", "bankAccount", "accountHolder"] });
    await PC.approveChange(db, admin, r.pending!.id);
    expect(await db.sellerPayoutAccount.findUniqueOrThrow({ where: { userId: seller.id } })).toMatchObject({ bankName: "우리은행", bankAccount: "1002-333-444555", accountHolder: "판매자", bizRegNo: "123-45-67890", updatedBy: admin.id });
    expect((await db.user.findUniqueOrThrow({ where: { id: seller.id } })).name).toBe("판매자 새이름");
    expect(await db.auditLog.count({ where: { action: "seller_account.update", targetId: seller.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "user.update", targetId: seller.id } })).toBe(1);
    const logs = await pii({ purpose: "admin.partner_changes.approve", targetId: seller.id });
    expect(logs.map((l) => l.targetType).sort()).toEqual(["seller_account", "user"]);
    // the seller's masked view (내 정산) matches
    expect(await (await import("@/server/commerce/suppliers")).ownSellerAccountMasked(db, seller.id)).toMatchObject({ bankAccountMasked: expect.stringMatching(/^\*+4555$/) });
  });

  it("BROKER: no direct edit; office request shared by the office's brokers; approve applies through the office update", async () => {
    const O = await import("@/server/offices");
    expect(await code(O.updateOffice(broker1, "seed_office_1", { tel: "064-1" }, "ip"))).toBe("CHANGE_REQUEST_REQUIRED");
    const before = await db.brokerOffice.findUniqueOrThrow({ where: { id: "seed_office_1" } });
    for (const changes of [{ active: false }, { vatType: "GENERAL" }]) expect(await code(PC.submitOwnChange(db, broker1, { changes }))).toBe("ZOD");
    expect(await code(PC.submitOwnChange(db, broker1, { changes: { bizRegNo: "12345" } }))).toBe("ZOD"); // ###-##-#####
    const r = await PC.submitOwnChange(db, broker1, { changes: { tel: "064-777-8888", bizRegNo: "123-45-67890" } });
    expect((await PC.getOwnPartnerInfo(db, broker2)).pending?.id).toBe(r.pending!.id);
    expect((await db.brokerOffice.findUniqueOrThrow({ where: { id: "seed_office_1" } })).tel).toBe(before.tel);
    // 오늘 할 일 count
    const { opsTodo } = await import("@/server/ops/todo");
    expect((await opsTodo(admin, db)).partnerChanges).toBe(1);
    await PC.approveChange(db, admin, r.pending!.id);
    expect(await db.brokerOffice.findUniqueOrThrow({ where: { id: "seed_office_1" } })).toMatchObject({ tel: "064-777-8888", bizRegNo: "123-45-67890", active: true });
    expect(await db.auditLog.count({ where: { action: "office.update", targetId: "seed_office_1" } })).toBeGreaterThan(0);
    expect((await opsTodo(admin, db)).partnerChanges).toBe(0);
    // emptying the business number is allowed (ADMIN rule "" → null)
    const r2 = await PC.submitOwnChange(db, broker2, { changes: { bizRegNo: "" } });
    await PC.approveChange(db, admin, r2.pending!.id);
    expect((await db.brokerOffice.findUniqueOrThrow({ where: { id: "seed_office_1" } })).bizRegNo).toBeNull();
  });

  it("approval re-validates: a proposal that no longer passes the ADMIN rules is refused and nothing changes", async () => {
    const r = await PC.submitOwnChange(db, store2, { changes: { ownerName: "이대표" } });
    await db.partnerChangeRequest.update({ where: { id: r.pending!.id }, data: { proposed: { ownerName: "이대표", bankAccount: "abc" } } });
    expect(await code(PC.approveChange(db, admin, r.pending!.id))).toBe("ZOD");
    expect((await db.partnerChangeRequest.findUniqueOrThrow({ where: { id: r.pending!.id } })).status).toBe("PENDING");
    expect((await db.store.findUniqueOrThrow({ where: { id: "seed_store_2" } })).ownerName).not.toBe("이대표");
  });
});
