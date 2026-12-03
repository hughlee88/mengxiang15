import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { StaffShell } from "@/components/admin/StaffShell";
import { StatsView } from "@/components/admin/StatsView";
import { featureEnabled } from "@/components/customer/MyPageFlag";

export const metadata: Metadata = { title: "통계" };

async function Gate() {
  await connection();
  if (!(await featureEnabled("stats"))) {
    return (
      <div className="empty" role="status">
        <h1 style={{ fontSize: 20 }}>통계 (준비 중)</h1>
        <p>통계 화면이 꺼져 있습니다. 설정 → 기능 켜기/끄기에서 “통계”를 켜면 표시됩니다.</p>
      </div>
    );
  }
  return <StatsView />;
}

/** /admin/stats — 월간·연간 방문자 · 문의 · 계약 · 계약 금액, 매장별 · 매물별 (ADMIN, flag `stats`) */
export default function StatsPage() {
  return (
    <StaffShell current="stats" need="stats:read">
      <Suspense fallback={<div className="empty" role="status">불러오는 중…</div>}>
        <Gate />
      </Suspense>
    </StaffShell>
  );
}
