import type { User } from "../db";
import { ROLE_PERMISSIONS } from "../rbac/permissions";

/** The signed-in user's own profile (self — no PII access log needed). */
export function selfView(u: Pick<User, "id" | "role" | "name" | "nickname" | "email" | "wechatId" | "phone" | "officeId" | "storeId" | "agencyId" | "partnerId" | "mustChangePassword" | "mustChangePin">) {
  return {
    id: u.id,
    role: u.role,
    name: u.name,
    nickname: u.nickname,
    email: u.email,
    wechatId: u.wechatId,
    phone: u.phone,
    officeId: u.officeId,
    storeId: u.storeId,
    agencyId: u.agencyId,
    partnerId: u.partnerId,
    /** staff: must change the ADMIN-set password before using the app (/admin/password) */
    mustChangePassword: u.role !== "CUSTOMER" && u.mustChangePassword,
    /** customer: PIN from before the 6-digit rule → must set a new 6-digit PIN first (/[locale]/login shows the form) */
    mustChangePin: u.role === "CUSTOMER" && u.mustChangePin,
    permissions: ROLE_PERMISSIONS[u.role],
  };
}
