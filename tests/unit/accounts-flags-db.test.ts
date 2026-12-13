/**
 * 사무소·직원 계정 한도 (HANDOFF 2.5: 3 offices × 2 brokers, 10 interpreters — settings, server-enforced), the feature
 * flag API, and guest-inquiry linking on customer login (same visitor cookie AND same WeChat ID only).
 * Skipped unless M15_TEST_DATABASE_URL points at a freshly MIGRATED throwaway database (seed not needed):
 *   createdb m15_test_acc && DATABASE_URL=…/m15_test_acc npx prisma migrate deploy
 *   M15_TEST_DATABASE_URL=…/m15_test_acc npx vitest run tests/unit/accounts-flags-db.test.ts
 * NOT idempotent: use a new database each run.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    throw e;
  }
}

const PW = "Strong-pass-2026";
let seq = 0;
const email = (p: string) => `${p}${++seq}@acc.test`;

d("account limits · feature flags · guest inquiry linking", () => {
  let db: ReturnType<typeof import("@/server/db")["getDb"]>;
  let admin: { id: string; role: "ADMIN" };
  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    const u = await db.user.create({ data: { role: "ADMIN", email: email("admin"), name: "운영자" } });
    admin = { id: u.id, role: "ADMIN" };
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  it("limits come from settings (migration account_limits)", async () => {
    const { accountLimitUsage } = await import("@/server/account-limits");
    expect(await accountLimitUsage(db)).toMatchObject({ maxOffices: 3, maxBrokersPerOffice: 2, maxInterpreters: 10, activeOffices: 0, activeInterpreters: 0 });
  });

  it("offices: max 3 active; a stopped office frees a slot; re-activation is checked; brokers cannot change status", async () => {
    const { createOffice, updateOffice } = await import("@/server/offices");
    const mk = (n: number, extra: object = {}) => createOffice(admin, { name: `사무소${n}`, addr: "제주시", tel: "064", regNo: `R${n}`, brokerName: `대표${n}`, ...extra }, "ip");
    const o1 = await mk(1);
    await mk(2);
    const o3 = await mk(3);
    expect(await code(mk(4))).toBe("LIMIT_OFFICES");
    // created stopped → allowed (does not count)
    const o5 = await mk(5, { active: false });
    expect(o5.active).toBe(false);
    expect(await code(updateOffice(admin, o5.id, { active: true }, "ip"))).toBe("LIMIT_OFFICES");
    await updateOffice(admin, o3.id, { active: false }, "ip");
    expect((await updateOffice(admin, o5.id, { active: true }, "ip")).active).toBe(true);
    // editing an already active office (no status change) is not blocked by the limit
    expect((await updateOffice(admin, o1.id, { tel: "064-111" }, "ip")).tel).toBe("064-111");
    const audit = await db.auditLog.count({ where: { action: "office.create" } });
    expect(audit).toBe(4);

    // broker of o1 may edit the 5 legal fields but not the status
    const b = await db.user.create({ data: { role: "BROKER", email: email("b"), name: "b", officeId: o1.id } });
    const broker = { id: b.id, role: "BROKER" as const, officeId: o1.id };
    await expect(updateOffice(broker, o1.id, { active: false }, "ip")).rejects.toThrow();
    expect((await db.brokerOffice.findUniqueOrThrow({ where: { id: o1.id } })).active).toBe(true);
    await db.user.delete({ where: { id: b.id } });
  });

  it("brokers: max 2 active per office; inactive office refused; disabling frees a slot; re-enable is checked", async () => {
    const { createStaffUser, patchUser } = await import("@/server/users");
    const offices = await db.brokerOffice.findMany({ where: { active: true }, orderBy: { createdAt: "asc" } });
    const [oa, ob] = [offices[0]!, offices[1]!];
    const mk = (officeId: string) => createStaffUser(admin, { role: "BROKER", email: email("broker"), name: "중개사", password: PW, officeId, phone: "010-1234-5678" }, "ip");
    const b1 = await mk(oa.id);
    expect(b1.phone).toBe("010-1234-5678");
    await mk(oa.id);
    expect(await code(mk(oa.id))).toBe("LIMIT_BROKERS");
    await mk(ob.id); // other office has its own slots
    const stopped = await db.brokerOffice.findFirstOrThrow({ where: { active: false } });
    expect(await code(mk(stopped.id))).toBe("OFFICE_INACTIVE");
    await patchUser(admin, b1.id, { status: "DISABLED" }, "ip");
    const b4 = await mk(oa.id);
    expect(await code(patchUser(admin, b1.id, { status: "ACTIVE" }, "ip"))).toBe("LIMIT_BROKERS");
    await patchUser(admin, b4.id, { status: "DISABLED" }, "ip");
    expect((await patchUser(admin, b1.id, { status: "ACTIVE" }, "ip")).status).toBe("ACTIVE");
    // name / phone / unlock / password edits of an active account are not limit-checked
    expect((await patchUser(admin, b1.id, { name: "대표 중개사", phone: null, unlock: true }, "ip")).name).toBe("대표 중개사");
  });

  it("interpreters: max 10 active (concurrent creations cannot exceed it); the limit is a setting", async () => {
    const { createStaffUser } = await import("@/server/users");
    const { setSetting } = await import("@/server/settings");
    const mk = () => createStaffUser(admin, { role: "INTERPRETER", email: email("interp"), name: "통역원", password: PW }, "ip");
    const r = await Promise.allSettled(Array.from({ length: 12 }, () => mk()));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(10);
    for (const x of r) if (x.status === "rejected") expect((x.reason as ApiError).code).toBe("LIMIT_INTERPRETERS");
    expect(await db.user.count({ where: { role: "INTERPRETER", status: "ACTIVE" } })).toBe(10);
    await setSetting(db, "account.maxInterpreters", 11, admin, { reason: "test" });
    await mk();
    expect(await code(mk())).toBe("LIMIT_INTERPRETERS");
    // roles without a limit
    const store = await db.store.create({ data: { code: "S9001", name: "매장" } });
    await createStaffUser(admin, { role: "STORE", email: email("store"), name: "사장님", password: PW, storeId: store.id }, "ip");
    await createStaffUser(admin, { role: "SELLER", email: email("seller"), name: "판매자", password: PW }, "ip");
  });

  it("non-ADMIN cannot create offices / users", async () => {
    const { createStaffUser } = await import("@/server/users");
    const { createOffice } = await import("@/server/offices");
    const b = await db.user.findFirstOrThrow({ where: { role: "BROKER", status: "ACTIVE" } });
    const broker = { id: b.id, role: "BROKER" as const, officeId: b.officeId };
    expect(await code(createOffice(broker, { name: "x" }, "ip"))).toBe("FORBIDDEN");
    expect(await code(createStaffUser(broker, { role: "BROKER", email: email("x"), name: "x", password: PW, officeId: b.officeId }, "ip"))).toBe("FORBIDDEN");
  });

  it("feature flags: ADMIN toggles (audited); other roles are refused", async () => {
    const { listFeatureFlags, setFeatureFlag, isFeatureEnabled } = await import("@/server/flags");
    const before = await listFeatureFlags(admin, db);
    expect(before.items.map((f) => f.key)).toEqual(["autoTranslate", "stats", "mypage"]);
    // migrations: autoTranslate / stats start off; mypage was turned on by the owner (2026-12-13, migration customer_contact_display)
    expect(Object.fromEntries(before.items.map((f) => [f.key, f.enabled]))).toEqual({ autoTranslate: false, stats: false, mypage: true });
    const r = await setFeatureFlag(admin, "stats", { enabled: true }, "1.2.3.4", db);
    expect(r).toMatchObject({ key: "stats", enabled: true, updatedBy: admin.id });
    expect(await isFeatureEnabled(db, "stats")).toBe(true);
    const a = await db.auditLog.findFirstOrThrow({ where: { action: "feature_flag.update", targetId: "stats" } });
    expect(a).toMatchObject({ actorId: admin.id, before: { enabled: false }, after: { enabled: true }, ip: "1.2.3.4" });
    const b = await db.user.findFirstOrThrow({ where: { role: "BROKER", status: "ACTIVE" } });
    expect(await code(setFeatureFlag({ id: b.id, role: "BROKER", officeId: b.officeId }, "stats", { enabled: false }, null, db))).toBe("FORBIDDEN");
    expect(await isFeatureEnabled(db, "stats")).toBe(true);
    await setFeatureFlag(admin, "stats", { enabled: false }, null, db);
    expect(await isFeatureEnabled(db, "stats")).toBe(false);
  });

  it("guest inquiries: linked on login only when visitor cookie AND WeChat ID both match", async () => {
    const { linkVisitorToUser } = await import("@/server/tracking/scan");
    const v1 = "v" + "1".repeat(32);
    const v2 = "v" + "2".repeat(32);
    await db.visitor.createMany({ data: [{ id: v1 }, { id: v2 }] });
    const inq = (id: string, visitorId: string | null, wechatId: string) =>
      db.inquiry.create({ data: { id, kind: "ASK", visitorId, wechatId, name: "", consentAt: new Date(), consentVersion: "v1" } });
    await inq("g_same", v1, "WxCustomer_9"); // same browser, same WeChat ID (different case) → linked
    await inq("g_other_person", v1, "someone_else"); // same browser, other person → stays guest
    await inq("g_other_browser", v2, "wxcustomer_9"); // same WeChat ID typed on another browser → stays guest (privacy)
    await inq("g_no_visitor", null, "wxcustomer_9");
    const cust = await db.user.create({ data: { role: "CUSTOMER", wechatId: "wxcustomer_9", nickname: "客" } });
    await linkVisitorToUser(db, v1, cust.id, new Date(), { wechatId: cust.wechatId });
    const rows = await db.inquiry.findMany({ where: { id: { startsWith: "g_" } }, select: { id: true, userId: true } });
    expect(Object.fromEntries(rows.map((r) => [r.id, r.userId]))).toEqual({ g_same: cust.id, g_other_person: null, g_other_browser: null, g_no_visitor: null });
    expect(await db.auditLog.count({ where: { action: "inquiry.link_guest", targetId: cust.id } })).toBe(1);
    // an inquiry already owned by another account is never re-assigned
    const other = await db.user.create({ data: { role: "CUSTOMER", wechatId: "other_9", nickname: "o" } });
    await db.inquiry.create({ data: { id: "g_owned", kind: "ASK", visitorId: v1, userId: other.id, wechatId: "wxcustomer_9", name: "", consentAt: new Date(), consentVersion: "v1" } });
    await linkVisitorToUser(db, v1, cust.id, new Date(), { wechatId: cust.wechatId });
    expect((await db.inquiry.findUniqueOrThrow({ where: { id: "g_owned" } })).userId).toBe(other.id);

    // mypage (flag on) shows the linked guest inquiry
    const { setFeatureFlag } = await import("@/server/flags");
    await setFeatureFlag(admin, "mypage", { enabled: true }, null, db);
    const { myInquiries } = await import("@/server/commerce/me");
    const mine = (await myInquiries(db, { id: cust.id, role: "CUSTOMER" }, {})) as { items: { id: string }[] };
    expect(mine.items.map((i) => i.id)).toEqual(["g_same"]);
  });
});
