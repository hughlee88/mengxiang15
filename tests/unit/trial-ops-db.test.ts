/**
 * Production bootstrap on an EMPTY database (no seed): migrations alone provide the initial data; admin:create refusal /
 * --force-additional; trial:demo idempotency; /admin/outbox access. Skipped unless M15_TEST_DATABASE_URL points at a
 * freshly MIGRATED, NOT seeded throwaway database:
 *   createdb m15_test_boot && DATABASE_URL=…/m15_test_boot npx prisma migrate deploy
 *   M15_TEST_DATABASE_URL=…/m15_test_boot npx vitest run tests/unit/trial-ops-db.test.ts
 * NOT idempotent: use a new database each run.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;
let storageDir = "";

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    throw e;
  }
}

d("production bootstrap on an empty DB", () => {
  let db: ReturnType<typeof import("@/server/db")["getDb"]>;
  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-boot-storage-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  it("migrations alone provide settings, fee rules, party types, templates, flags; ADMIN missing is reported", async () => {
    expect(await db.user.count()).toBe(0);
    const { dbChecks } = await import("@/server/ops/readiness");
    const r = await dbChecks(db, { migrationsDir: path.resolve("prisma", "migrations") });
    const by = Object.fromEntries(r.checks.map((x) => [x.id, x.level]));
    expect(by).toMatchObject({ db: "ok", migrations: "ok", settings: "ok", fee_rules: "ok", party_types: "ok", fee_templates: "ok", feature_flags: "info", admin: "fail" });
  });

  it("two concurrent first-admin runs: exactly one wins (advisory lock), the other is refused", async () => {
    const { bootstrapAdmin } = await import("@/server/ops/admin-bootstrap");
    const r = await Promise.allSettled([
      bootstrapAdmin(db, { email: "race1@example.com", name: "r1", password: "Strong-pass-2026" }),
      bootstrapAdmin(db, { email: "race2@example.com", name: "r2", password: "Strong-pass-2026" }),
    ]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const rej = r.find((x) => x.status === "rejected") as PromiseRejectedResult;
    expect((rej.reason as ApiError).code).toBe("ADMIN_EXISTS");
    // reset for the next test (audit rows stay; users are removed)
    await db.user.deleteMany({ where: { email: { in: ["race1@example.com", "race2@example.com"] } } });
  });

  it("admin:create creates the first ADMIN with an audit row; refuses a second one unless forceAdditional", async () => {
    const { bootstrapAdmin } = await import("@/server/ops/admin-bootstrap");
    const a = await bootstrapAdmin(db, { email: "Ops@Example.com", name: "운영자", password: "Strong-pass-2026" }, { via: "test", operator: "t@h" });
    const u = await db.user.findUniqueOrThrow({ where: { id: a.id } });
    expect(u).toMatchObject({ role: "ADMIN", email: "ops@example.com", status: "ACTIVE" });
    expect(u.passwordHash).toMatch(/^\$argon2id\$/);
    const audit = await db.auditLog.findFirst({ where: { action: "user.bootstrap_admin", targetId: a.id } });
    expect(audit).not.toBeNull();
    expect(audit?.actorId).toBeNull();
    expect(audit?.after).toMatchObject({ email: "ops@example.com", forceAdditional: false, existingAdmins: 0, via: "test" });

    expect(await code(bootstrapAdmin(db, { email: "second@example.com", name: "둘째", password: "Strong-pass-2026" }))).toBe("ADMIN_EXISTS");
    expect(await db.user.count({ where: { role: "ADMIN" } })).toBe(1);
    expect(await code(bootstrapAdmin(db, { email: "ops@example.com", name: "중복", password: "Strong-pass-2026" }, { forceAdditional: true }))).toBe("EMAIL_TAKEN");
    expect(await code(bootstrapAdmin(db, { email: "third@example.com", name: "셋째", password: "weak" }, { forceAdditional: true }))).toBe("PASSWORD_LENGTH");
    const b = await bootstrapAdmin(db, { email: "second@example.com", name: "둘째", password: "Strong-pass-2026" }, { forceAdditional: true });
    expect(b.existingAdmins).toBe(1);
    expect(await db.user.count({ where: { role: "ADMIN" } })).toBe(2);

    const { dbChecks } = await import("@/server/ops/readiness");
    expect((await dbChecks(db)).checks.find((x) => x.id === "admin")?.level).toBe("ok");
  });

  it("trial:demo refuses without TRIAL_MODE, inserts a labelled set with TRIAL_MODE, and is idempotent", async () => {
    const { insertTrialDemo } = await import("@/server/ops/trial-demo");
    const demoMediaDir = path.resolve("demo", "media");
    expect(await code(insertTrialDemo(db, { env: { NODE_ENV: "production" }, demoMediaDir }))).toBe("TRIAL_MODE_REQUIRED");
    expect(await db.brokerOffice.count()).toBe(0);

    const env = { NODE_ENV: "production", TRIAL_MODE: "1" };
    const r1 = await insertTrialDemo(db, { env, demoMediaDir });
    expect(r1.passwordSource).toBe("generated");
    expect(r1.password).toMatch(/[A-Za-z]/);
    const counts = async () => ({
      offices: await db.brokerOffice.count(),
      brokers: await db.user.count({ where: { role: "BROKER" } }),
      interpreters: await db.user.count({ where: { role: "INTERPRETER" } }),
      stores: await db.store.count(),
      listings: await db.listing.count({ where: { status: "approved" } }),
      shop: await db.shopItem.count(),
      tours: await db.tour.count(),
      travel: await db.travelProduct.count(),
      partners: await db.partner.count(),
      media: await db.media.count(),
    });
    const c1 = await counts();
    expect(c1).toMatchObject({ offices: 1, brokers: 2, interpreters: 2, stores: 2, listings: 3, shop: 1, tours: 1, travel: 1, partners: 1 });
    for (const l of await db.listing.findMany({ include: { i18n: true } })) {
      expect(l.i18n.find((x) => x.lang === "ko")?.title).toContain("[체험용]");
      expect(l.i18n.find((x) => x.lang === "zh_CN")?.title).toContain("【演示】");
    }
    // a trial shows every screen: autoTranslate / stats / mypage are turned on (audited)
    const flags = await db.featureFlag.findMany({ where: { key: { in: ["autoTranslate", "stats", "mypage"] } } });
    expect(flags.map((f) => [f.key, f.enabled]).sort()).toEqual([["autoTranslate", true], ["mypage", true], ["stats", true]]);
    expect(await db.auditLog.count({ where: { action: "feature_flag.update" } })).toBe(2); // mypage is already on since migration customer_contact_display (2026-12-13)
    const r2 = await insertTrialDemo(db, { env, demoMediaDir });
    expect(r2.created).toEqual([]);
    expect(r2.passwordSource).toBe("unchanged");
    expect(await counts()).toEqual(c1);
  });

  it("outbox viewer: ADMIN only, PII-logged", async () => {
    const { listOutbox } = await import("@/server/notify/outbox");
    const admin = await db.user.findFirstOrThrow({ where: { role: "ADMIN" } });
    const broker = await db.user.findFirstOrThrow({ where: { role: "BROKER" } });
    await db.notification.create({ data: { channel: "EMAIL", address: "x@example.com", template: "INQ_NEW_V1", payload: { inquiryId: "i1", kind: "임대", target: "R-00001", createdAt: "2026-12-03 10:00", link: "http://l/x" } } });
    expect(await code(listOutbox({ id: broker.id, role: "BROKER", officeId: broker.officeId }, {}, "ip"))).toBe("FORBIDDEN");
    const r = await listOutbox({ id: admin.id, role: "ADMIN" }, { channel: "EMAIL" }, "ip");
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items[0]!.text).toBeTruthy();
    expect(await db.piiAccessLog.count({ where: { actorId: admin.id, targetType: "notification" } })).toBeGreaterThan(0);
  });
});
