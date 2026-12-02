import type { Metadata } from "next";
import { Suspense } from "react";
import { StaffShell } from "@/components/admin/StaffShell";
import { AgencyDetail } from "@/components/admin/ContentPages";

export const metadata: Metadata = { title: "여행사 상세" };

async function DetailFor({ params, searchParams }: { params: PageProps<"/admin/agencies/[id]">["params"]; searchParams: PageProps<"/admin/agencies/[id]">["searchParams"] }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  return <AgencyDetail key={id} id={id} justCreated={sp.new === "1"} />;
}

/** /admin/agencies/:id — edit + AGENCY login accounts */
export default function AgencyPage({ params, searchParams }: PageProps<"/admin/agencies/[id]">) {
  return (
    <StaffShell current="agencies" need="agency:manage">
      <Suspense fallback={<div className="empty" role="status">불러오는 중…</div>}>
        <DetailFor params={params} searchParams={searchParams} />
      </Suspense>
    </StaffShell>
  );
}
