import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { PartnerChangesAdmin } from "@/components/admin/PartnerChangesAdmin";

export const metadata: Metadata = { title: "거래처 변경 요청" };

/** /admin/partner-changes — ADMIN: partners' business info / payout account change requests (approve / reject) */
export default function PartnerChangesPage() {
  return (
    <StaffShell current="partnerchanges" need="partner_change:review">
      <PartnerChangesAdmin />
    </StaffShell>
  );
}
