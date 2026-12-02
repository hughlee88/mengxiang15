import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { AdInvoiceList } from "@/components/admin/AdInvoiceList";

export const metadata: Metadata = { title: "광고비" };

/** /admin/ads — 제휴 상점 월 광고비 청구 · 입금 · 취소 (ADMIN) */
export default function AdsPage() {
  return (
    <StaffShell current="ads" need="orders:manage">
      <AdInvoiceList />
    </StaffShell>
  );
}
