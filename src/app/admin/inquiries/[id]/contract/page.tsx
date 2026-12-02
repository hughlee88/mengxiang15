import type { Metadata } from "next";
import { Suspense } from "react";
import { StaffShell } from "@/components/admin/StaffShell";
import { ContractSubmissionPage } from "@/components/admin/ContractSubmission";

export const metadata: Metadata = { title: "계약 내용" };

async function ContractFor({ params }: { params: PageProps<"/admin/inquiries/[id]/contract">["params"] }) {
  const { id } = await params;
  return <ContractSubmissionPage inquiryId={id} />;
}

/**
 * /admin/inquiries/:id/contract — BROKER enters the signed contract + 계약서 사본; ADMIN confirms / rejects and records
 * the payment completion. Opened from the inquiry detail (/admin/inquiries/:id).
 */
export default function ContractPage({ params }: PageProps<"/admin/inquiries/[id]/contract">) {
  return (
    <StaffShell current="contract" need="contract:read">
      <Suspense fallback={<div className="empty" role="status">불러오는 중…</div>}>
        <ContractFor params={params} />
      </Suspense>
    </StaffShell>
  );
}
