import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { SettlementAdmin } from "@/components/admin/SettlementAdmin";

export const metadata: Metadata = { title: "부동산 정산" };

/** /admin/settlement — ADMIN: 건별 · 기간별/업체별 · 월 결산·지급 (real-estate brokerage fees) */
export default function SettlementPage() {
  return (
    <StaffShell current="settlement" need="settlement:manage">
      <SettlementAdmin />
    </StaffShell>
  );
}
