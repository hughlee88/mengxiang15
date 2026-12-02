import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { InquiryList } from "@/components/admin/InquiryList";

export const metadata: Metadata = { title: "상담 관리" };

/** /admin/inquiries — ADMIN all · BROKER own office · INTERPRETER assigned only (scoped by the API). */
export default function InquiriesPage() {
  return (
    <StaffShell current="inquiries" need="inquiry:read">
      <InquiryList />
    </StaffShell>
  );
}
