import type { Metadata } from "next";
import { Suspense } from "react";
import { StaffShell } from "@/components/admin/StaffShell";
import { PropertyHistory } from "@/components/admin/PropertyHistory";

export const metadata: Metadata = { title: "호실 이력" };

async function HistoryFor({ params }: { params: PageProps<"/admin/properties/[id]">["params"] }) {
  const { id } = await params;
  return <PropertyHistory id={id} />;
}

/** /admin/properties/:id — BROKER / ADMIN: unit, master listing, listing history across offices, other units of the building */
export default function PropertyPage({ params }: PageProps<"/admin/properties/[id]">) {
  return (
    <StaffShell current="properties" need="property:read">
      <Suspense fallback={<div className="empty" role="status">불러오는 중…</div>}>
        <HistoryFor params={params} />
      </Suspense>
    </StaffShell>
  );
}
