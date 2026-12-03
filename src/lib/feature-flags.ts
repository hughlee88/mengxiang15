/**
 * Known feature flags (rows in feature_flags, created by migrations) with plain Korean explanations for the ADMIN
 * '기능 켜기/끄기' tab. Shared by the server (API, readiness, trial demo) and the admin UI.
 */
export const FEATURE_FLAGS = [
  {
    key: "autoTranslate",
    title: "자동 번역 초안",
    on: "중개사·업체가 한국어로 저장하면 중국어·영어 번역 초안을 자동으로 만듭니다. 초안은 통역원이 확인해야 고객 화면에 나옵니다.",
    off: "번역 초안을 만들지 않습니다. 통역원이 직접 번역을 입력합니다.",
  },
  {
    key: "stats",
    title: "통계 화면",
    on: "운영자 메뉴의 '통계'에서 월·연 방문자, 문의·상담·계약 수, 계약 금액을 매장별·매물별로 볼 수 있습니다.",
    off: "통계 화면과 통계 API가 '아직 열리지 않은 기능'으로 표시됩니다. 방문·문의 기록은 계속 쌓입니다.",
  },
  {
    key: "mypage",
    title: "고객 마이페이지",
    on: "회원 고객이 찜한 물건, 문의 내역(다시 제출 포함), 주문 내역을 볼 수 있습니다.",
    off: "고객 화면에서 마이페이지 메뉴가 보이지 않고, 관련 API도 닫힙니다.",
  },
] as const;

export type FeatureFlagKey = (typeof FEATURE_FLAGS)[number]["key"];
export const FEATURE_FLAG_KEYS: FeatureFlagKey[] = FEATURE_FLAGS.map((f) => f.key);

export function isFeatureFlagKey(k: string): k is FeatureFlagKey {
  return (FEATURE_FLAG_KEYS as string[]).includes(k);
}
