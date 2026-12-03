import type { Metadata } from "next";
import { AccountsAdmin } from "@/components/admin/AccountsAdmin";
import { StaffShell } from "@/components/admin/StaffShell";

export const metadata: Metadata = { title: "사무소·직원 계정" };

/** /admin/accounts — ADMIN: 중개사무소 등록·수정, 직원 계정(중개사·통역원·매장·판매자·여행사·광고주·운영자) 만들기·관리 */
export default function AccountsPage() {
  return (
    <StaffShell current="accounts" need="user:manage">
      <AccountsAdmin />
    </StaffShell>
  );
}
