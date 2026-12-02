import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { ApprovalQueue } from "@/components/admin/ContentPages";

export const metadata: Metadata = { title: "승인 대기" };

/** /admin/approvals — ADMIN: pending listings + content (GET /api/admin/content/pending) */
export default function ApprovalsPage() {
  return (
    <StaffShell current="approvals" need="content:approve">
      <ApprovalQueue />
    </StaffShell>
  );
}
