import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { CommerceSettlement } from "@/components/admin/CommerceSettlement";

export const metadata: Metadata = { title: "쇼핑·여행 정산" };

/** /admin/commerce — 판매자·여행사 월 결산 · 지급 · 합계 (ADMIN) */
export default function CommercePage() {
  return (
    <StaffShell current="commerce" need="orders:manage">
      <CommerceSettlement />
    </StaffShell>
  );
}
