import type { Metadata } from "next";
import { Suspense } from "react";
import { StaffShell } from "@/components/admin/StaffShell";
import { TravelBookingDetail } from "@/components/admin/TravelBookingDetail";

export const metadata: Metadata = { title: "예약 실적" };

async function DetailFor({ params }: { params: PageProps<"/admin/travel-bookings/[id]">["params"] }) {
  const { id } = await params;
  return <TravelBookingDetail id={id} />;
}

/** /admin/travel-bookings/:id — booking result, commission, status actions; ADMIN: commission received, corrections. */
export default function TravelBookingPage({ params }: PageProps<"/admin/travel-bookings/[id]">) {
  return (
    <StaffShell current="travelbookings" need="travel_booking:read">
      <Suspense fallback={<div className="empty" role="status">불러오는 중…</div>}>
        <DetailFor params={params} />
      </Suspense>
    </StaffShell>
  );
}
