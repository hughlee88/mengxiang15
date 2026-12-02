import { authed, json } from "@/server/http";
import { getProperty } from "@/server/properties/service";

/** GET /api/properties/:id — unit, its listing history (approved-at-least-once or own office) and other units of the building */
export const GET = authed<{ id: string }>({ action: "property:read" }, async ({ params, user }) => json(await getProperty(user, params.id)));
