import { z } from "zod";
import { getDb } from "@/server/db";
import { authed, json, notFound, readJson } from "@/server/http";
import { isSettingKey, setSetting } from "@/server/settings";

type P = { key: string };

/** GET /api/admin/settings/:key — full change history, newest first */
export const GET = authed<P>({ action: "settings:read" }, async ({ params }) => {
  if (!isSettingKey(params.key)) throw notFound();
  const rows = await getDb().setting.findMany({ where: { key: params.key }, orderBy: { effectiveFrom: "desc" } });
  return json({
    key: params.key,
    history: rows.map((r) => ({ id: r.id, value: r.value, effectiveFrom: r.effectiveFrom.toISOString(), changedBy: r.changedBy, reason: r.reason, createdAt: r.createdAt.toISOString() })),
  });
});

const body = z.object({ value: z.unknown(), reason: z.string().trim().min(1).max(300), effectiveFrom: z.iso.datetime().optional() }).strict();

/** PUT /api/admin/settings/:key { value, reason, effectiveFrom? } — inserts a new version (ADMIN) */
export const PUT = authed<P>({ action: "settings:write" }, async ({ req, params, user, ip }) => {
  if (!isSettingKey(params.key)) throw notFound();
  const b = body.parse(await readJson(req));
  const row = await setSetting(getDb(), params.key, b.value, user, { reason: b.reason, effectiveFrom: b.effectiveFrom ? new Date(b.effectiveFrom) : undefined, ip });
  return json({ id: row.id, key: row.key, value: row.value, effectiveFrom: row.effectiveFrom.toISOString() }, { status: 201 });
});
