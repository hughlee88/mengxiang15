import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { CommerceOwn } from "@/components/admin/CommerceOwn";

export const metadata: Metadata = { title: "내 정산" };

/** /admin/commerce/own — 판매자 · 여행사 · 광고주 본인 정산 (no customer data) */
export default function CommerceOwnPage() {
  return (
    <StaffShell current="commerceown" need="commerce:settlement_own">
      <CommerceOwn />
    </StaffShell>
  );
}
