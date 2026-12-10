/**
 * Rent listings: 임대인 최소 요구 기간 (minMonths) is required to submit and approve (owner decision 2026-12-10).
 * Existing approved listings without it stay public (no retroactive hiding) but show it as missing in the editor and
 * cannot be re-submitted until it is filled. DB integration against a THROWAWAY database after
 * `prisma migrate deploy` + `prisma db seed`. Skipped unless M15_TEST_DATABASE_URL is set.
 * NOT idempotent: run against a freshly migrated + seeded database each time.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    if (e instanceof Error) return e.name;
    throw e;
  }
}

const LEGAL = {
  addr: "제주시 노형동 (예시)", areaM2: "33", objType: "MULTI_HOUSEHOLD", dealType: "MONTHLY", deposit: 1000000, rent: 850000, mgmtFee: 70000,
  mgmtItems: "수도", floorsTotal: 8, floor: "6층", approvalDate: "2016-05-20", direction: "S", rooms: 1, baths: 1, moveIn: "즉시 입주", parking: "1대",
};

d("rent listings — minimum rental period required (DB)", () => {
  let db: ReturnType<typeof import("@/server/db")["getDb"]>;
  let L: typeof import("@/server/listings/service");
  let admin: Actor, broker1: Actor;
  let newId = "";
  let legacyId = "";

  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    L = await import("@/server/listings/service");
    (await import("@/server/translate/jobs")).setTranslationScheduler(() => {});
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId } as Actor;
    };
    admin = await u("admin@m15.local");
    broker1 = await u("broker1@m15.local");
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  it("a new rent listing without it shows it as missing and cannot be submitted (422 TERMS_INCOMPLETE)", async () => {
    const l = await L.createListing(broker1, { sec: "rent", area: "nohyeong", legal: LEGAL }, "ip");
    newId = l.id;
    const v = await L.getListing(broker1, newId);
    expect(v.missingLegal.map((m) => m.key)).toEqual(["terms.minMonths"]);
    expect(await code(L.transitionListing(broker1, newId, "submit", undefined, "ip"))).toBe("TERMS_INCOMPLETE");
    expect((await db.listing.findUniqueOrThrow({ where: { id: newId } })).status).toBe("draft");
  });

  it("0 months is not accepted; ≥ 1 month clears it → submit and approve work", async () => {
    expect(await code(L.updateListing(broker1, newId, { terms: { minMonths: 0 } }, "ip"))).toBe("ZodError");
    await L.updateListing(broker1, newId, { terms: { minMonths: 2 } }, "ip");
    expect((await L.getListing(broker1, newId)).missingLegal).toEqual([]);
    expect((await L.transitionListing(broker1, newId, "submit", undefined, "ip")).status).toBe("pending");
    expect((await L.transitionListing(admin, newId, "approve", undefined, "ip")).status).toBe("approved");
  });

  it("an estate listing never needs it", async () => {
    const e = await L.createListing(broker1, { sec: "estate", ptype: "apt", legal: { ...LEGAL, dealType: "SALE", sale: 350000000 } }, "ip");
    expect((await L.getListing(broker1, e.id)).missingLegal.map((m) => m.key)).not.toContain("terms.minMonths");
  });

  it("an approved listing from before the rule stays public, shows it as missing, and cannot be re-submitted until filled", async () => {
    const seed = await db.listing.findFirstOrThrow({ where: { sec: "rent", status: "approved", officeId: broker1.officeId! }, orderBy: { listingNo: "asc" } });
    legacyId = seed.id;
    await db.listing.update({ where: { id: legacyId }, data: { minMonths: null } }); // as if registered before the rule
    // still public (no retroactive hiding)
    expect((await L.getPublicListing(legacyId, "zh-CN")).id).toBe(legacyId);
    expect((await db.listing.findUniqueOrThrow({ where: { id: legacyId } })).status).toBe("approved");
    // the editor shows the red marker (missing item)
    expect((await L.getListing(broker1, legacyId)).missingLegal.map((m) => m.key)).toContain("terms.minMonths");
    // taken back to edit → cannot be submitted again without it
    expect((await L.transitionListing(broker1, legacyId, "withdraw", undefined, "ip")).status).toBe("draft");
    expect(await code(L.transitionListing(broker1, legacyId, "submit", undefined, "ip"))).toBe("TERMS_INCOMPLETE");
    await L.updateListing(broker1, legacyId, { terms: { minMonths: 1 } }, "ip");
    expect((await L.transitionListing(broker1, legacyId, "submit", undefined, "ip")).status).toBe("pending");
  });
});
