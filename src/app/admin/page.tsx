import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { ListingList } from "@/components/admin/ListingList";

export const metadata: Metadata = { title: "매물 관리" };

export default function AdminHome() {
  return (
    <StaffShell current="listings">
      <ListingList />
    </StaffShell>
  );
}
