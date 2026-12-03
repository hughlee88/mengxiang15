/**
 * 계정 수 한도 (HANDOFF 2.5): 공인중개사 최대 N개 사무소 × 사무소당 M명, 통역원 최대 K명.
 * Values are settings (account.maxOffices / account.maxBrokersPerOffice / account.maxInterpreters, migration
 * account_limits) — no numbers in code. Only ACTIVE rows count: a stopped office or a DISABLED account frees its slot,
 * and re-activating one is checked again. Callers run inside a transaction and call lockAccountLimits(tx) first so two
 * concurrent creations cannot both take the last slot.
 */
import { ApiError } from "./errors";
import type { Tx } from "./db";
import { getSetting } from "./settings";

/** pg_advisory_xact_lock key for account-limit checks (arbitrary constant, distinct from other locks) */
const LOCK_KEY = 7_315_002;

export async function lockAccountLimits(tx: Tx) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_KEY})`;
}

const full = (code: string, msg: string, limit: number, current: number) => new ApiError(409, code, msg, { limit, current });

/** another ACTIVE office may be added (excludeOfficeId: the office being re-activated) */
export async function assertOfficeCapacity(tx: Tx, excludeOfficeId?: string) {
  const limit = await getSetting(tx, "account.maxOffices");
  const current = await tx.brokerOffice.count({ where: { active: true, ...(excludeOfficeId ? { id: { not: excludeOfficeId } } : {}) } });
  if (current >= limit)
    throw full("LIMIT_OFFICES", `중개사무소는 최대 ${limit}곳까지 운영할 수 있습니다 (현재 운영 중 ${current}곳). 쓰지 않는 사무소를 '운영 중지'로 바꾼 뒤 다시 하세요.`, limit, current);
}

/** another ACTIVE broker account may be added to this office */
export async function assertBrokerCapacity(tx: Tx, officeId: string, excludeUserId?: string) {
  const office = await tx.brokerOffice.findUnique({ where: { id: officeId }, select: { active: true } });
  if (!office) throw new ApiError(400, "BAD_LINK", "연결 대상(사무소·매장 등)이 없습니다.");
  if (!office.active) throw new ApiError(409, "OFFICE_INACTIVE", "운영 중지된 중개사무소에는 활성 중개사 계정을 둘 수 없습니다. 먼저 사무소를 '운영 중'으로 바꾸세요.");
  const limit = await getSetting(tx, "account.maxBrokersPerOffice");
  const current = await tx.user.count({ where: { role: "BROKER", status: "ACTIVE", officeId, ...(excludeUserId ? { id: { not: excludeUserId } } : {}) } });
  if (current >= limit)
    throw full("LIMIT_BROKERS", `한 사무소에는 공인중개사 계정을 최대 ${limit}개(대표·직원)까지 둘 수 있습니다 (현재 ${current}개). 쓰지 않는 계정을 '사용 중지'로 바꾼 뒤 다시 하세요.`, limit, current);
}

/** another ACTIVE interpreter account may be added */
export async function assertInterpreterCapacity(tx: Tx, excludeUserId?: string) {
  const limit = await getSetting(tx, "account.maxInterpreters");
  const current = await tx.user.count({ where: { role: "INTERPRETER", status: "ACTIVE", ...(excludeUserId ? { id: { not: excludeUserId } } : {}) } });
  if (current >= limit)
    throw full("LIMIT_INTERPRETERS", `통역원 계정은 최대 ${limit}개까지 둘 수 있습니다 (현재 ${current}개). 쓰지 않는 계정을 '사용 중지'로 바꾼 뒤 다시 하세요.`, limit, current);
}

/** GET /api/admin/account-limits — ADMIN '사무소·직원 계정' header: limits in force + current usage (no PII) */
export async function accountLimitUsage(db: Pick<Tx, "setting" | "brokerOffice" | "user">) {
  const [maxOffices, maxBrokersPerOffice, maxInterpreters] = [
    await getSetting(db, "account.maxOffices"),
    await getSetting(db, "account.maxBrokersPerOffice"),
    await getSetting(db, "account.maxInterpreters"),
  ];
  const activeOffices = await db.brokerOffice.count({ where: { active: true } });
  const brokers = await db.user.groupBy({ by: ["officeId"], where: { role: "BROKER", status: "ACTIVE" }, _count: { _all: true } });
  const activeInterpreters = await db.user.count({ where: { role: "INTERPRETER", status: "ACTIVE" } });
  return {
    maxOffices, maxBrokersPerOffice, maxInterpreters, activeOffices, activeInterpreters,
    activeBrokersByOffice: Object.fromEntries(brokers.filter((b) => b.officeId).map((b) => [b.officeId!, b._count._all])),
  };
}
