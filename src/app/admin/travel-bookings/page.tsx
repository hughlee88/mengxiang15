import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { TravelBookings } from "@/components/admin/TravelBookings";

export const metadata: Metadata = { title: "여행 실적·수수료" };

/** /admin/travel-bookings — ADMIN: 여행사 실적·수수료 (all agencies); AGENCY: own bookings and commission (scoped by the API). */
export default function TravelBookingsPage() {
  return (
    <StaffShell current="travelbookings" need="travel_booking:read">
      <TravelBookings />
    </StaffShell>
  );
}
