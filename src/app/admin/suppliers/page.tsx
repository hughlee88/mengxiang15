import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { SuppliersAdmin } from "@/components/admin/SuppliersAdmin";

export const metadata: Metadata = { title: "상품공급자·판매자" };

/** /admin/suppliers — ADMIN: 직접 판매자 (SELLER accounts) · 상품 공급자 (platform purchase suppliers) */
export default function SuppliersPage() {
  return (
    <StaffShell current="suppliers" need="supplier:manage">
      <SuppliersAdmin />
    </StaffShell>
  );
}
