/**
 * First ADMIN account (운영자) for a fresh production database — used by `npm run admin:create`
 * (scripts/admin-create.ts → dist/admin-create.js in the image). The production DB starts EMPTY (no seed), so this is
 * the only way to get the first staff login; every other account is then created by that ADMIN in the staff screens.
 *
 * Rules:
 *  - refuses when an ADMIN already exists (any status), unless `forceAdditional` (--force-additional)
 *  - the existing staff password policy (checkPasswordRules) applies; email must be unused
 *  - one transaction under an advisory lock (two concurrent runs cannot both create "the first" ADMIN)
 *  - audit log `user.bootstrap_admin` (actor = null: no logged-in user; `via` + OS user/host recorded)
 */
import { z } from "zod";
import { writeAudit } from "../audit";
import { checkPasswordRules, hashSecret } from "../auth/password";
import { normalizeEmail } from "../auth/service";
import { ApiError } from "../errors";
import { Prisma, type Db } from "../db";

export interface BootstrapAdminInput {
  email: string;
  name: string;
  password: string;
  phone?: string | null;
}

export interface BootstrapAdminOpts {
  forceAdditional?: boolean;
  /** recorded in the audit log, e.g. "cli" */
  via?: string;
  /** recorded in the audit log (OS user@host of the operator running the CLI) */
  operator?: string | null;
}

const inputSchema = z
  .object({
    email: z.string().trim().email("이메일 형식이 올바르지 않습니다.").max(200),
    name: z.string().trim().min(1, "이름을 입력하세요.").max(60, "이름은 60자 이하여야 합니다."),
    password: z.string().max(200),
    phone: z.string().trim().max(30).optional().nullable(),
  })
  .strict();

/** Validation only (no DB) — the CLI calls it before asking for a password confirmation. */
export function validateBootstrapInput(raw: BootstrapAdminInput): { email: string; name: string; password: string; phone: string | null } {
  const r = inputSchema.safeParse(raw);
  if (!r.success) throw new ApiError(400, "VALIDATION", r.error.issues.map((i) => i.message).join(" / "));
  const email = normalizeEmail(r.data.email);
  const pw = checkPasswordRules(r.data.password, email);
  if (!pw.ok) throw new ApiError(400, pw.code, pw.message);
  return { email, name: r.data.name, password: r.data.password, phone: r.data.phone?.trim() || null };
}

/** advisory lock key (pg_advisory_xact_lock) — serialises bootstrap runs */
const LOCK_KEY = 15_000_001;

export async function bootstrapAdmin(db: Db, raw: BootstrapAdminInput, opts: BootstrapAdminOpts = {}): Promise<{ id: string; email: string; existingAdmins: number }> {
  const input = validateBootstrapInput(raw);
  const passwordHash = await hashSecret(input.password);
  try {
    return await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_KEY})`;
      const existingAdmins = await tx.user.count({ where: { role: "ADMIN" } });
      if (existingAdmins > 0 && !opts.forceAdditional)
        throw new ApiError(409, "ADMIN_EXISTS", `운영자(ADMIN) 계정이 이미 ${existingAdmins}개 있습니다. 추가로 만들려면 --force-additional 을 붙이세요. (보통은 기존 운영자가 관리 화면에서 계정을 만듭니다.)`);
      if (await tx.user.findUnique({ where: { email: input.email }, select: { id: true } }))
        throw new ApiError(409, "EMAIL_TAKEN", "이미 사용 중인 이메일입니다.");
      const u = await tx.user.create({ data: { role: "ADMIN", email: input.email, name: input.name, phone: input.phone, passwordHash } });
      await writeAudit(tx, {
        actor: null,
        action: "user.bootstrap_admin",
        targetType: "user",
        targetId: u.id,
        after: { role: u.role, email: u.email, name: u.name, forceAdditional: !!opts.forceAdditional, existingAdmins, via: opts.via ?? "cli", operator: opts.operator ?? null },
      });
      return { id: u.id, email: u.email!, existingAdmins };
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new ApiError(409, "EMAIL_TAKEN", "이미 사용 중인 이메일입니다.");
    throw e;
  }
}
