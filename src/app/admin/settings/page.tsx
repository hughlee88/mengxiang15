import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { FeeRulesSettings } from "@/components/admin/FeeRulesSettings";

export const metadata: Metadata = { title: "설정" };

/** /admin/settings — ADMIN: 중개보수 요율표 · 배분 규칙 · 당사자 유형 · 쇼핑·여행·광고 기본 수수료 (HANDOFF 3.6) */
export default function SettingsPage() {
  return (
    <StaffShell current="settings" need="feerules:write">
      <FeeRulesSettings />
    </StaffShell>
  );
}
