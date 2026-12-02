import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { SettlementMine } from "@/components/admin/SettlementOwn";

export const metadata: Metadata = { title: "내 정산" };

/** /admin/settlement/mine — BROKER / INTERPRETER: own real-estate fee shares (STORE sees them on /admin/store) */
export default function MySettlementPage() {
  return (
    <StaffShell current="mysettlement" need="settlement:read_own">
      <SettlementMine />
    </StaffShell>
  );
}
