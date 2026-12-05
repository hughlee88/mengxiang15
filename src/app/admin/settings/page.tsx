import type { Metadata } from "next";
import { StaffShell } from "@/components/admin/StaffShell";
import { FeeRulesSettings } from "@/components/admin/FeeRulesSettings";
import { pick } from "@/i18n";
import { FOOTER_BIZ_KEYS } from "@/lib/business-info-view";

export const metadata: Metadata = { title: "설정" };

/**
 * /admin/settings — ADMIN: 중개보수 요율표 · 배분 규칙 · 당사자 유형 · 쇼핑·여행·광고 기본 수수료 (HANDOFF 3.6) · 기능 켜기/끄기 ·
 * 사업자 정보 (footer labels of the three customer dictionaries are passed for the live preview)
 */
export default function SettingsPage() {
  const footerLabels = { "zh-CN": pick("zh-CN", FOOTER_BIZ_KEYS), ko: pick("ko", FOOTER_BIZ_KEYS), en: pick("en", FOOTER_BIZ_KEYS) };
  return (
    <StaffShell current="settings" need="feerules:write">
      <FeeRulesSettings footerLabels={footerLabels} />
    </StaffShell>
  );
}
