import type { Metadata } from "next";
import { Suspense } from "react";
import { StaffShell } from "@/components/admin/StaffShell";
import { InquiryDetail } from "@/components/admin/InquiryDetail";

export const metadata: Metadata = { title: "상담 상세" };

async function DetailFor({ params }: { params: PageProps<"/admin/inquiries/[id]">["params"] }) {
  const { id } = await params;
  return <InquiryDetail id={id} />;
}

/** /admin/inquiries/:id — customer data (PII access logged), status / 연락함 / 상담 진행 / memo, ADMIN assignment + attribution. */
export default function InquiryPage({ params }: PageProps<"/admin/inquiries/[id]">) {
  return (
    <StaffShell current="inquiries" need="inquiry:read">
      <Suspense fallback={<div className="empty" role="status">불러오는 중…</div>}>
        <DetailFor params={params} />
      </Suspense>
    </StaffShell>
  );
}
