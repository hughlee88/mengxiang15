import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { AgencyList } from "@/components/admin/ContentPages";

export const metadata: Metadata = { title: "여행사" };

/** /admin/agencies — ADMIN: travel agency master data */
export default function AgenciesPage() {
  return (
    <StaffShell current="agencies" need="agency:manage">
      <AgencyList />
    </StaffShell>
  );
}
