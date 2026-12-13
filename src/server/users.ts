import { z } from "zod";
import { logPiiAccess, writeAudit } from "./audit";
import { ApiError, forbidden, notFound } from "./errors";
import { getDb, Prisma, type Tx, type User } from "./db";
import { assertBrokerCapacity, assertInterpreterCapacity, lockAccountLimits } from "./account-limits";
import { checkPasswordRules, hashSecret } from "./auth/password";
import { normalizeEmail } from "./auth/service";
import type { Actor } from "./rbac/ownership";
import { can, STAFF_ROLES, type Role } from "./rbac/permissions";

/** Admin view of a user. Contains PII (phone, wechatId, email) → every call is logged in pii_access_logs. */
function adminUserView(u: User) {
  return {
    id: u.id, role: u.role, email: u.email, wechatId: u.wechatId, name: u.name, nickname: u.nickname, phone: u.phone,
    officeId: u.officeId, storeId: u.storeId, agencyId: u.agencyId, partnerId: u.partnerId, status: u.status,
    lockedUntil: u.lockedUntil?.toISOString() ?? null, lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
    hasTotp: !!u.totpSecret, mustChangePassword: u.mustChangePassword, createdAt: u.createdAt.toISOString(),
    /** suspended because the agency / office was deactivated (거래 중단) — restored automatically on re-activation */
    partnerSuspended: u.partnerSuspendedAt !== null,
  };
}

const PII_FIELDS = ["email", "wechatId", "name", "nickname", "phone"];

export async function listUsers(actor: Actor, q: { role?: Role; take?: number; cursor?: string }, ip: string) {
  if (!can(actor.role, "user:manage")) throw forbidden();
  const db = getDb();
  const take = Math.min(Math.max(q.take ?? 50, 1), 200);
  const rows = await db.user.findMany({
    where: q.role ? { role: q.role } : {},
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: take + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, take);
  if (page.length) {
    await db.piiAccessLog.createMany({
      data: page.map((u) => ({ actorId: actor.id, actorRole: actor.role, targetType: "user", targetId: u.id, fields: PII_FIELDS, purpose: "admin.users.list", ip })),
    });
  }
  return { items: page.map(adminUserView), nextCursor: rows.length > take ? page[page.length - 1]!.id : null };
}

const createSchema = z
  .object({
    role: z.enum(STAFF_ROLES as [Role, ...Role[]]),
    email: z.string().trim().email().max(200),
    password: z.string().max(200),
    name: z.string().trim().min(1).max(60),
    phone: z.string().trim().max(30).optional().nullable(),
    officeId: z.string().max(40).optional().nullable(),
    storeId: z.string().max(40).optional().nullable(),
    agencyId: z.string().max(40).optional().nullable(),
    partnerId: z.string().max(40).optional().nullable(),
  })
  .strict();

function assertLinks(role: Role, l: { officeId?: string | null; storeId?: string | null; agencyId?: string | null; partnerId?: string | null }) {
  if (role === "BROKER" && !l.officeId) throw new ApiError(400, "OFFICE_REQUIRED", "공인중개사 계정은 중개사무소를 지정해야 합니다.");
  if (role === "STORE" && !l.storeId) throw new ApiError(400, "STORE_REQUIRED", "매장 계정은 매장을 지정해야 합니다.");
  if (role === "AGENCY" && !l.agencyId) throw new ApiError(400, "AGENCY_REQUIRED", "여행사 계정은 여행사를 지정해야 합니다.");
  if (role === "ADVERTISER" && !l.partnerId) throw new ApiError(400, "PARTNER_REQUIRED", "광고주 계정은 제휴 상점을 지정해야 합니다.");
}

/** account-number limits (HANDOFF 2.5) for roles that have one; takes the limits lock for the rest of the transaction */
async function checkSeatFor(tx: Tx, role: Role, officeId: string | null, excludeUserId?: string, agencyId?: string | null) {
  // 거래 중단 (src/server/partner-status.ts): no active AGENCY account for a stopped agency (brokers: assertBrokerCapacity)
  if (role === "AGENCY" && agencyId) {
    const a = await tx.agency.findUnique({ where: { id: agencyId }, select: { active: true } });
    if (a && !a.active) throw new ApiError(409, "AGENCY_INACTIVE", "거래 중지된 여행사에는 활성 계정을 둘 수 없습니다. 먼저 여행사를 '거래 중'으로 바꾸세요.");
  }
  if (role !== "BROKER" && role !== "INTERPRETER") return;
  await lockAccountLimits(tx);
  if (role === "BROKER") {
    if (!officeId) throw new ApiError(400, "OFFICE_REQUIRED", "공인중개사 계정은 중개사무소를 지정해야 합니다.");
    await assertBrokerCapacity(tx, officeId, excludeUserId);
  } else await assertInterpreterCapacity(tx, excludeUserId);
}

/**
 * ADMIN creates staff accounts (customers self-register). Links not matching the role are cleared.
 * The ADMIN-set first password must be changed at the first login (mustChangePassword).
 */
export async function createStaffUser(actor: Actor, body: unknown, ip: string) {
  if (!can(actor.role, "user:manage")) throw forbidden();
  const input = createSchema.parse(body);
  const email = normalizeEmail(input.email);
  const pw = checkPasswordRules(input.password, email);
  if (!pw.ok) throw new ApiError(400, pw.code, pw.message);
  assertLinks(input.role, input);
  const db = getDb();
  try {
    const passwordHash = await hashSecret(input.password);
    return await db.$transaction(async (tx) => {
      await checkSeatFor(tx, input.role, input.officeId ?? null, undefined, input.role === "AGENCY" ? input.agencyId : null);
      const u = await tx.user.create({
        data: {
          role: input.role, email, name: input.name, phone: input.phone || null, passwordHash, mustChangePassword: true,
          officeId: input.role === "BROKER" ? input.officeId : null,
          storeId: input.role === "STORE" ? input.storeId : null,
          agencyId: input.role === "AGENCY" ? input.agencyId : null,
          partnerId: input.role === "ADVERTISER" ? input.partnerId : null,
        },
      });
      await writeAudit(tx, { actor, action: "user.create", targetType: "user", targetId: u.id, after: { ...adminUserView(u) }, ip });
      return adminUserView(u);
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new ApiError(409, "EMAIL_TAKEN", "이미 사용 중인 이메일입니다.");
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003") throw new ApiError(400, "BAD_LINK", "연결 대상(사무소·매장 등)이 없습니다.");
    throw e;
  }
}

/** exported: the 내 정보 change request of a direct seller (name / phone) is validated with the same rules */
export const patchSchema = z
  .object({
    status: z.enum(["ACTIVE", "DISABLED"]).optional(),
    password: z.string().max(200).optional(),
    name: z.string().trim().min(1).max(60).optional(),
    phone: z.string().trim().max(30).nullable().optional(),
    unlock: z.literal(true).optional(),
  })
  .strict();

/**
 * Status / password reset / unlock. Disabling or resetting the password revokes all sessions.
 * Resetting ANOTHER user's password makes them change it at the next login (mustChangePassword).
 */
export async function patchUser(actor: Actor, id: string, body: unknown, ip: string) {
  if (!can(actor.role, "user:manage")) throw forbidden();
  const input = patchSchema.parse(body);
  const db = getDb();
  const u = await db.user.findUnique({ where: { id } });
  if (!u) throw notFound();
  if (id === actor.id && input.status === "DISABLED") throw new ApiError(400, "SELF_DISABLE", "자기 계정은 비활성화할 수 없습니다.");
  const data: Prisma.UserUpdateInput = {};
  // an ADMIN decision on the account replaces the 거래 중단 mark: re-activating the partner later leaves it as set here
  if (input.status) Object.assign(data, { status: input.status, partnerSuspendedAt: null });
  if (input.name) data.name = input.name;
  if (input.phone !== undefined) data.phone = input.phone || null;
  if (input.unlock) Object.assign(data, { lockedUntil: null, failedAttempts: 0 });
  if (input.password !== undefined) {
    if (u.role === "CUSTOMER") throw new ApiError(400, "CUSTOMER_PIN", "고객 계정은 비밀번호가 아닌 PIN을 씁니다.");
    const pw = checkPasswordRules(input.password, u.email);
    if (!pw.ok) throw new ApiError(400, pw.code, pw.message);
    data.passwordHash = await hashSecret(input.password);
    if (id !== actor.id) data.mustChangePassword = true;
  }
  return db.$transaction(async (tx) => {
    if (input.status === "ACTIVE" && u.status !== "ACTIVE") await checkSeatFor(tx, u.role, u.officeId, id, u.agencyId);
    const after = await tx.user.update({ where: { id }, data });
    if (input.status === "DISABLED" || input.password !== undefined) await tx.session.deleteMany({ where: { userId: id } });
    await writeAudit(tx, {
      actor, action: "user.update", targetType: "user", targetId: id,
      before: { status: u.status, name: u.name, phone: u.phone, lockedUntil: u.lockedUntil },
      after: { status: after.status, name: after.name, phone: after.phone, lockedUntil: after.lockedUntil, passwordReset: input.password !== undefined, mustChangePassword: after.mustChangePassword },
      ip,
    });
    await logPiiAccess(tx, { actor, targetType: "user", targetId: id, fields: PII_FIELDS, purpose: "admin.users.update", ip });
    return adminUserView(after);
  });
}
