import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { StoreOwnerHome } from "@/components/admin/StoreOwnerHome";

export const metadata: Metadata = { title: "내 매장" };

/** /admin/store — STORE (QR 매장 사장님): own profile + dashboard. No shop / travel figures. */
export default function StoreOwnerPage() {
  return (
    <StaffShell current="store" need="store:read_own">
      <StoreOwnerHome />
    </StaffShell>
  );
}
