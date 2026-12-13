import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { MyPartnerInfo } from "@/components/admin/MyPartnerInfo";

export const metadata: Metadata = { title: "내 정보" };

/** /admin/my-info — STORE / BROKER / AGENCY / SELLER: own business info + payout account, change requests (ADMIN approves) */
export default function MyInfoPage() {
  return (
    <StaffShell current="myinfo" need="partner_info:request_own">
      <MyPartnerInfo />
    </StaffShell>
  );
}
