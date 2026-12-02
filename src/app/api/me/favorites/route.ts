import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { addFavorite, listFavorites, removeFavorite } from "@/server/commerce/me";

/** GET /api/me/favorites?lang&type=listing|shop|tour|travel|partner — CUSTOMER: own favorites with public cards */
export const GET = authed({ action: "me:favorites" }, async ({ req, user }) => json(await listFavorites(getDb(), user, Object.fromEntries(req.nextUrl.searchParams))));

/** POST /api/me/favorites {type, id} — CUSTOMER (idempotent) */
export const POST = authed({ action: "me:favorites" }, async ({ req, user }) => json(await addFavorite(getDb(), user, await readJson(req)), { status: 201 }));

/** DELETE /api/me/favorites {type, id} (JSON body) or ?type=&id= — CUSTOMER */
export const DELETE = authed({ action: "me:favorites" }, async ({ req, user }) => {
  const sp = req.nextUrl.searchParams;
  const body = sp.get("type") || sp.get("id") ? { type: sp.get("type"), id: sp.get("id") } : await readJson(req);
  return json(await removeFavorite(getDb(), user, body));
});
