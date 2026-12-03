/**
 * Feature flags (feature_flags table, ADMIN-editable). A missing row = off.
 * API handlers behind a flag answer 404 FEATURE_DISABLED while it is off.
 */
import { z } from "zod";
import { FEATURE_FLAGS, isFeatureFlagKey } from "@/lib/feature-flags";
import { writeAudit } from "./audit";
import { ApiError, forbidden, notFound } from "./errors";
import { getDb, type Db, type Tx } from "./db";
import type { Actor } from "./rbac/ownership";
import { can } from "./rbac/permissions";

export async function isFeatureEnabled(db: Db | Tx, key: string): Promise<boolean> {
  const f = await db.featureFlag.findUnique({ where: { key }, select: { enabled: true } });
  return !!f?.enabled;
}

export const featureDisabled = (key: string) => new ApiError(404, "FEATURE_DISABLED", "이 기능은 아직 열리지 않았습니다.", { flag: key });

export async function requireFeature(db: Db | Tx, key: string): Promise<void> {
  if (!(await isFeatureEnabled(db, key))) throw featureDisabled(key);
}

/** GET /api/admin/feature-flags — ADMIN. Known flags (in a fixed order) with their current state; a missing row = off. */
export async function listFeatureFlags(actor: Actor, db: Db = getDb()) {
  if (!can(actor.role, "settings:read")) throw forbidden();
  const rows = await db.featureFlag.findMany();
  const by = new Map(rows.map((r) => [r.key, r]));
  return {
    items: FEATURE_FLAGS.map((f) => {
      const r = by.get(f.key);
      return { key: f.key, title: f.title, on: f.on, off: f.off, enabled: !!r?.enabled, updatedBy: r?.updatedBy ?? null, updatedAt: r?.updatedAt.toISOString() ?? null };
    }),
  };
}

const patchSchema = z.object({ enabled: z.boolean() }).strict();

/** PATCH /api/admin/feature-flags/:key { enabled } — ADMIN; audited (feature_flag.update). Unknown keys → 404. */
export async function setFeatureFlag(actor: Actor, key: string, body: unknown, ip: string | null, db: Db = getDb()) {
  if (!can(actor.role, "settings:write")) throw forbidden();
  if (!isFeatureFlagKey(key)) throw notFound();
  const { enabled } = patchSchema.parse(body);
  const info = FEATURE_FLAGS.find((f) => f.key === key)!;
  return db.$transaction(async (tx) => {
    const before = await tx.featureFlag.findUnique({ where: { key } });
    const row = await tx.featureFlag.upsert({
      where: { key },
      create: { key, enabled, description: info.title, updatedBy: actor.id },
      update: { enabled, updatedBy: actor.id },
    });
    await writeAudit(tx, { actor, action: "feature_flag.update", targetType: "feature_flag", targetId: key, before: { enabled: before?.enabled ?? false }, after: { enabled }, ip });
    return { key, enabled: row.enabled, updatedBy: row.updatedBy, updatedAt: row.updatedAt.toISOString() };
  });
}
