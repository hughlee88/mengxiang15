import type { User } from "../db";
import { ROLE_PERMISSIONS } from "../rbac/permissions";

/** The signed-in user's own profile (self — no PII access log needed). */
export function selfView(u: Pick<User, "id" | "role" | "name" | "nickname" | "email" | "wechatId" | "phone" | "officeId" | "storeId" | "agencyId" | "partnerId">) {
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
    permissions: ROLE_PERMISSIONS[u.role],
  };
}
