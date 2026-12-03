import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { OutboxView } from "@/components/admin/OutboxView";

export const metadata: Metadata = { title: "알림 발송함" };

/** /admin/outbox — ADMIN: latest notifications with rendered text (시험 운영: dev 발송함 확인용) */
export default function OutboxPage() {
  return (
    <StaffShell current="outbox" need="outbox:read">
      <OutboxView />
    </StaffShell>
  );
}
