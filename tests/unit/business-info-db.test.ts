/**
 * 사업자 정보 on a fresh DB: migration value {} (nothing in code / migrations), ADMIN-only PUT with reason + audit +
 * new version, public whitelist, check:ready, office bizRegNo / vatType storage.
 * Skipped unless M15_TEST_DATABASE_URL points at a freshly MIGRATED throwaway database. NOT idempotent.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;

const VALUE = {
  companyName: "예시상사 주식회사", representative: "홍길동", bizRegNo: "000-00-00000", mailOrderRegNo: "", address: "예시시 예시로 1",
  addressZh: "示例市示例路1号", customerPhone: "000-0000-0000", customerEmail: "help@example.com",
  privacyOfficer: { name: "김예시", title: "이사", phone: "010-0000-0000", email: "privacy@example.com" }, hostingProvider: "예시클라우드",
};

d("business info (DB)", () => {
  let db: ReturnType<typeof import("@/server/db")["getDb"]>;
  let admin: { id: string; role: "ADMIN" };
  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    const u = await db.user.create({ data: { role: "ADMIN", email: "admin@biz.test", name: "운영자" } });
    admin = { id: u.id, role: "ADMIN" };
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  it("initial migration value is an empty object → public null, admin not configured, check:ready reports it", async () => {
    const { getBusinessInfoAdmin, getPublicBusinessInfo } = await import("@/server/business-info");
    const row = await db.setting.findFirst({ where: { key: "business.info" } });
    expect(row?.value).toEqual({});
    expect(await getPublicBusinessInfo(db, "zh-CN")).toBeNull();
    expect(await getBusinessInfoAdmin(db)).toMatchObject({ configured: false, value: null });
    const { dbChecks } = await import("@/server/ops/readiness");
    const r = await dbChecks(db, { env: { NODE_ENV: "production" } });
    expect(r.checks.find((c) => c.id === "business_info")?.level).toBe("fail");
    expect(r.checks.find((c) => c.id === "settings")?.level).toBe("ok");
  });

  it("PUT: ADMIN only, validated, versioned + audited; public returns the whitelist only", async () => {
    const { putBusinessInfo, getBusinessInfoAdmin, getPublicBusinessInfo } = await import("@/server/business-info");
    await expect(putBusinessInfo(db, VALUE, { id: "x", role: "BROKER" }, { reason: "r" })).rejects.toMatchObject({ status: 403 });
    const bad = await putBusinessInfo(db, { ...VALUE, bizRegNo: "12345" }, admin, { reason: "r" }).catch((e) => e);
    expect(bad).toBeInstanceOf(ApiError);
    expect((bad as ApiError).code).toBe("VALIDATION");
    expect(await db.setting.count({ where: { key: "business.info" } })).toBe(1);

    const v = await putBusinessInfo(db, VALUE, admin, { reason: "최초 입력", ip: "ip" });
    expect(v.configured).toBe(true);
    expect(v.value).not.toHaveProperty("mailOrderRegNo"); // empty optional not stored
    expect(v.value?.privacyOfficer.title).toBe("이사");
    expect(await db.setting.count({ where: { key: "business.info" } })).toBe(2);
    const audit = await db.auditLog.findFirst({ where: { action: "settings.change", targetId: "business.info" } });
    expect(audit?.actorId).toBe(admin.id);
    expect((await getBusinessInfoAdmin(db)).reason).toBe("최초 입력");

    const zh = (await getPublicBusinessInfo(db, "zh-CN"))!;
    expect(zh.address).toBe("示例市示例路1号");
    expect(zh.companyName).toBe(VALUE.companyName);
    expect(zh.mailOrderRegNo).toBeNull();
    expect(JSON.stringify(zh)).not.toContain("이사");
    expect(Object.keys(zh.privacyOfficer).sort()).toEqual(["email", "name", "phone"]);

    const { dbChecks } = await import("@/server/ops/readiness");
    const r = await dbChecks(db, { env: { NODE_ENV: "production" } });
    expect(r.checks.find((c) => c.id === "business_info")?.level).toBe("ok");
  });

  it("broker office: free-text regNo, staff-only bizRegNo / vatType stored; brokers cannot change them", async () => {
    const { createOffice, updateOffice, getOffice } = await import("@/server/offices");
    const o = await createOffice(admin, { name: "예시사무소", addr: "예시시", tel: "000-000-0000", regNo: "가-0000-0000", brokerName: "예시", bizRegNo: "000-00-00000", vatType: "SIMPLIFIED" }, "ip");
    expect(o).toMatchObject({ regNo: "가-0000-0000", bizRegNo: "000-00-00000", vatType: "SIMPLIFIED" });
    const u = await updateOffice(admin, o.id, { bizRegNo: "", vatType: null }, "ip");
    expect(u).toMatchObject({ bizRegNo: null, vatType: null });
    const b = await db.user.create({ data: { role: "BROKER", email: "b@biz.test", name: "b", officeId: o.id } });
    const broker = { id: b.id, role: "BROKER" as const, officeId: o.id };
    await expect(updateOffice(broker, o.id, { vatType: "GENERAL" }, "ip")).rejects.toThrow();
    expect((await getOffice(broker, o.id)).vatType).toBeNull();
  });
});
