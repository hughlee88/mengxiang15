/**
 * Notification templates (HANDOFF 2.4). Codes and texts MUST match docs/alimtalk-templates.md — the Kakao alimtalk
 * templates are registered in NCP SENS from that file, and SENS rejects a message whose text differs from the approved
 * template. A unit test checks that every Kakao text below appears verbatim in the doc.
 * Variables are written `#{name}` (Kakao syntax) and the payload keys are the same Korean names.
 * Payloads never contain customer personal data (WeChat ID, name, phone) — staff open the link (logged) to see it.
 */
export const TEMPLATE_CODES = [
  "INQ_NEW_V1", "INQ_NEW_BROKER_V1", "INQ_ASSIGNED_V1", "INQ_REMIND_V1", "CONTRACT_SUBMITTED_V1", "CONTRACT_REJECTED_V1", "INQ_COMMERCE_V1",
  "LISTING_IMPORT_REVIEW_V1", "FIND_REQUEST_V2", "PARTNERSHIP_V1", "INQ_TOUR_V1", "TRAVEL_COMMISSION_OVERDUE_V1", "TRAVEL_RESULT_NEEDED_V1",
] as const;
/**
 * Retired codes (owner decision 2026-12-10), kept here only as documentation. Queued rows with these codes fail as
 * UNKNOWN_TEMPLATE instead of being sent: FIND_REQUEST_V1 carried customer-typed text (brand / product name).
 */
export const RETIRED_TEMPLATE_CODES = ["FIND_REQUEST_V1"] as const;
export type TemplateCode = (typeof TEMPLATE_CODES)[number];

export interface TemplateDef {
  /** variable names used in the texts (payload keys) */
  vars: readonly string[];
  /** Kakao alimtalk body (정보성 메시지) */
  kakao: string;
  emailSubject: string;
  emailText: string;
}

export const TEMPLATES: Record<TemplateCode, TemplateDef> = {
  INQ_NEW_V1: {
    vars: ["물건번호", "문의종류", "접수시각", "응답기한분", "링크"],
    kakao: `[梦想15分钟] 새 문의 접수 안내

새 문의가 접수되었습니다.

- 물건번호: #{물건번호}
- 문의 종류: #{문의종류}
- 접수 시각: #{접수시각}

접수 후 #{응답기한분}분 안에 고객에게 위챗으로 연락해 주세요.
문의 내용 확인: #{링크}`,
    emailSubject: "[梦想15分钟] 새 문의 접수 (#{물건번호})",
    emailText: `새 문의가 접수되었습니다.

물건번호: #{물건번호}
문의 종류: #{문의종류}
접수 시각: #{접수시각}

접수 후 #{응답기한분}분 안에 고객에게 위챗으로 연락해 주세요.
문의 내용 확인: #{링크}

이 메일은 발신 전용입니다.`,
  },
  INQ_NEW_BROKER_V1: {
    vars: ["물건번호", "문의종류", "접수시각", "링크"],
    kakao: `[梦想15分钟] 문의 확인 안내

우리 사무소 매물에 새 문의가 접수되었습니다.

- 물건번호: #{물건번호}
- 문의 종류: #{문의종류}
- 접수 시각: #{접수시각}

고객 첫 연락은 플랫폼 상담원(梦想15分钟 공식 위챗)이 합니다. 중개사무소에서는 고객에게 먼저 연락하지 마시고, 문의 내용만 확인해 주세요.
문의 확인: #{링크}`,
    emailSubject: "[梦想15分钟] 문의 확인 (#{물건번호})",
    emailText: `우리 사무소 매물에 새 문의가 접수되었습니다.

물건번호: #{물건번호}
문의 종류: #{문의종류}
접수 시각: #{접수시각}

고객 첫 연락은 플랫폼 상담원(梦想15分钟 공식 위챗)이 합니다. 중개사무소에서는 고객에게 먼저 연락하지 마시고, 문의 내용만 확인해 주세요.
문의 확인: #{링크}

이 메일은 발신 전용입니다.`,
  },
  INQ_ASSIGNED_V1: {
    vars: ["물건번호", "문의종류", "접수시각", "링크"],
    kakao: `[梦想15分钟] 통역 배정 안내

담당 통역원으로 배정된 문의가 있습니다.

- 물건번호: #{물건번호}
- 문의 종류: #{문의종류}
- 접수 시각: #{접수시각}

문의 내용 확인: #{링크}`,
    emailSubject: "[梦想15分钟] 통역 배정 (#{물건번호})",
    emailText: `담당 통역원으로 배정된 문의가 있습니다.

물건번호: #{물건번호}
문의 종류: #{문의종류}
접수 시각: #{접수시각}

문의 내용 확인: #{링크}

이 메일은 발신 전용입니다.`,
  },
  INQ_REMIND_V1: {
    vars: ["물건번호", "문의종류", "접수시각", "경과분", "링크"],
    kakao: `[梦想15分钟] 미응답 문의 재알림

접수 후 #{경과분}분이 지나도록 연락 기록이 없는 문의가 있습니다.

- 물건번호: #{물건번호}
- 문의 종류: #{문의종류}
- 접수 시각: #{접수시각}

담당자 연락 여부를 확인해 주세요.
문의 내용 확인: #{링크}`,
    emailSubject: "[梦想15分钟] 미응답 문의 재알림 (#{물건번호})",
    emailText: `접수 후 #{경과분}분이 지나도록 연락 기록이 없는 문의가 있습니다.

물건번호: #{물건번호}
문의 종류: #{문의종류}
접수 시각: #{접수시각}

담당자 연락 여부를 확인해 주세요.
문의 내용 확인: #{링크}

이 메일은 발신 전용입니다.`,
  },
  CONTRACT_SUBMITTED_V1: {
    vars: ["물건번호", "중개사무소", "제출시각", "링크"],
    kakao: `[梦想15分钟] 계약 내용 확인 요청

공인중개사가 계약 내용을 제출했습니다.

- 물건번호: #{물건번호}
- 중개사무소: #{중개사무소}
- 제출 시각: #{제출시각}

내용을 확인한 뒤 확인 또는 반려 처리해 주세요.
계약 내용 확인: #{링크}`,
    emailSubject: "[梦想15分钟] 계약 내용 확인 요청 (#{물건번호})",
    emailText: `공인중개사가 계약 내용을 제출했습니다.

물건번호: #{물건번호}
중개사무소: #{중개사무소}
제출 시각: #{제출시각}

내용을 확인한 뒤 확인 또는 반려 처리해 주세요.
계약 내용 확인: #{링크}

이 메일은 발신 전용입니다.`,
  },
  INQ_COMMERCE_V1: {
    vars: ["문의종류", "상품명", "접수시각", "응답기한분", "링크"],
    kakao: `[梦想15分钟] 상품 문의 접수 안내

상품·서비스에 새 문의가 접수되었습니다.

- 문의 종류: #{문의종류}
- 상품명: #{상품명}
- 접수 시각: #{접수시각}

고객 연락은 플랫폼 상담원이 접수 후 #{응답기한분}분 안에 위챗으로 진행합니다.
자세히 보기: #{링크}`,
    emailSubject: "[梦想15分钟] 상품 문의 접수 (#{상품명})",
    emailText: `상품·서비스에 새 문의가 접수되었습니다.

문의 종류: #{문의종류}
상품명: #{상품명}
접수 시각: #{접수시각}

고객 연락은 플랫폼 상담원이 접수 후 #{응답기한분}분 안에 위챗으로 진행합니다.
자세히 보기: #{링크}

이 메일은 발신 전용입니다.`,
  },
  CONTRACT_REJECTED_V1: {
    vars: ["물건번호", "반려사유", "링크"],
    kakao: `[梦想15分钟] 계약 내용 반려 안내

제출하신 계약 내용이 반려되었습니다.

- 물건번호: #{물건번호}
- 반려 사유: #{반려사유}

내용을 고친 뒤 다시 제출해 주세요.
계약 내용 수정: #{링크}`,
    emailSubject: "[梦想15分钟] 계약 내용 반려 (#{물건번호})",
    emailText: `제출하신 계약 내용이 반려되었습니다.

물건번호: #{물건번호}
반려 사유: #{반려사유}

내용을 고친 뒤 다시 제출해 주세요.
계약 내용 수정: #{링크}

이 메일은 발신 전용입니다.`,
  },
  FIND_REQUEST_V2: {
    vars: ["접수시각", "응답기한분", "링크"],
    kakao: `[梦想15分钟] 구해 주세요 요청 접수

새 구해 주세요 요청이 1건 접수되었습니다.

- 접수 시각: #{접수시각}

접수 후 #{응답기한분}분 안에 고객에게 연락해 주세요.
요청 내용 확인: #{링크}`,
    emailSubject: "[梦想15分钟] 구해 주세요 요청 1건 (#{접수시각})",
    emailText: `새 구해 주세요 요청이 1건 접수되었습니다.

접수 시각: #{접수시각}

접수 후 #{응답기한분}분 안에 고객에게 연락해 주세요.
요청 내용 확인: #{링크}

이 메일은 발신 전용입니다.`,
  },
  PARTNERSHIP_V1: {
    vars: ["부문", "연락수단", "사진", "접수시각", "응답기한분", "링크"],
    kakao: `[梦想15分钟] 제휴 문의 접수

플랫폼과의 제휴 문의가 접수되었습니다.

- 부문: #{부문}
- 남긴 연락처: #{연락수단}
- 첨부 사진: #{사진}
- 접수 시각: #{접수시각}

접수 후 #{응답기한분}분 안에 확인해 주세요.
문의 내용 확인: #{링크}`,
    emailSubject: "[梦想15分钟] 제휴 문의 (#{부문})",
    emailText: `플랫폼과의 제휴 문의가 접수되었습니다.

부문: #{부문}
남긴 연락처: #{연락수단}
첨부 사진: #{사진}
접수 시각: #{접수시각}

접수 후 #{응답기한분}분 안에 확인해 주세요.
문의 내용 확인: #{링크}

이 메일은 발신 전용입니다.`,
  },
  INQ_TOUR_V1: {
    vars: ["상품명", "여행사", "여행일", "인원", "접수시각", "응답기한분", "링크"],
    kakao: `[梦想15分钟] 여행 상품 예약 문의 접수

여행 상품에 예약 문의가 접수되었습니다.

- 상품명: #{상품명}
- 담당 여행사: #{여행사}
- 여행 희망일: #{여행일}
- 인원: #{인원}
- 접수 시각: #{접수시각}

담당 여행사가 접수 후 #{응답기한분}분 안에 고객에게 직접 연락하고, 예약이 확정되면 예약 실적을 입력해 주세요.
문의 내용 확인: #{링크}`,
    emailSubject: "[梦想15分钟] 여행 상품 예약 문의 (#{상품명})",
    emailText: `여행 상품에 예약 문의가 접수되었습니다.

상품명: #{상품명}
담당 여행사: #{여행사}
여행 희망일: #{여행일}
인원: #{인원}
접수 시각: #{접수시각}

담당 여행사가 접수 후 #{응답기한분}분 안에 고객에게 직접 연락하고, 예약이 확정되면 예약 실적을 입력해 주세요.
문의 내용 확인: #{링크}

이 메일은 발신 전용입니다.`,
  },
  TRAVEL_COMMISSION_OVERDUE_V1: {
    vars: ["예약번호", "여행사", "상품명", "이용일", "수수료", "납부기한", "링크"],
    kakao: `[梦想15分钟] 여행 수수료 납부 기한 경과

납부 기한이 지난 플랫폼 수수료가 있습니다.

- 예약번호: #{예약번호}
- 여행사: #{여행사}
- 상품명: #{상품명}
- 이용일: #{이용일}
- 수수료: #{수수료}
- 납부 기한: #{납부기한}

플랫폼 계좌로 송금한 뒤 운영자가 확인하면 납부 완료로 바뀝니다.
실적·수수료 확인: #{링크}`,
    emailSubject: "[梦想15分钟] 여행 수수료 납부 기한 경과 (#{예약번호})",
    emailText: `납부 기한이 지난 플랫폼 수수료가 있습니다.

예약번호: #{예약번호}
여행사: #{여행사}
상품명: #{상품명}
이용일: #{이용일}
수수료: #{수수료}
납부 기한: #{납부기한}

플랫폼 계좌로 송금한 뒤 운영자가 확인하면 납부 완료로 바뀝니다.
실적·수수료 확인: #{링크}

이 메일은 발신 전용입니다.`,
  },
  TRAVEL_RESULT_NEEDED_V1: {
    vars: ["예약번호", "여행사", "상품명", "이용일", "링크"],
    kakao: `[梦想15分钟] 여행 예약 결과 입력 요청

이용일이 지났는데 결과가 입력되지 않은 예약이 있습니다.

- 예약번호: #{예약번호}
- 여행사: #{여행사}
- 상품명: #{상품명}
- 이용일: #{이용일}

이용 완료·노쇼·취소 중 하나로 결과를 입력해 주세요. 결과를 입력해야 수수료가 확정됩니다.
예약 결과 입력: #{링크}`,
    emailSubject: "[梦想15分钟] 여행 예약 결과 입력 요청 (#{예약번호})",
    emailText: `이용일이 지났는데 결과가 입력되지 않은 예약이 있습니다.

예약번호: #{예약번호}
여행사: #{여행사}
상품명: #{상품명}
이용일: #{이용일}

이용 완료·노쇼·취소 중 하나로 결과를 입력해 주세요. 결과를 입력해야 수수료가 확정됩니다.
예약 결과 입력: #{링크}

이 메일은 발신 전용입니다.`,
  },
  LISTING_IMPORT_REVIEW_V1: {
    vars: ["물건번호", "중개사무소", "원본물건번호", "불러온범위", "요청시각", "링크"],
    kakao: `[梦想15分钟] 불러온 자료 검토 요청

이전 매물 자료를 불러온 매물이 승인 요청되었습니다.

- 물건번호: #{물건번호}
- 중개사무소: #{중개사무소}
- 불러온 물건번호: #{원본물건번호}
- 불러온 범위: #{불러온범위}
- 요청 시각: #{요청시각}

불러온 자료를 검토하고 검토 완료를 누른 뒤 승인해 주세요.
매물 확인: #{링크}`,
    emailSubject: "[梦想15分钟] 불러온 자료 검토 요청 (#{물건번호})",
    emailText: `이전 매물 자료를 불러온 매물이 승인 요청되었습니다.

물건번호: #{물건번호}
중개사무소: #{중개사무소}
불러온 물건번호: #{원본물건번호}
불러온 범위: #{불러온범위}
요청 시각: #{요청시각}

불러온 자료를 검토하고 검토 완료를 누른 뒤 승인해 주세요.
매물 확인: #{링크}

이 메일은 발신 전용입니다.`,
  },
};

export function isTemplateCode(v: string): v is TemplateCode {
  return (TEMPLATE_CODES as readonly string[]).includes(v);
}

/** Kakao variable values are limited in length; long values (e.g. a rejection reason) are cut. */
export const VAR_MAX = 200;

export function fill(text: string, vars: Record<string, unknown>): string {
  return text.replace(/#\{([^}]+)\}/g, (_m, k: string) => {
    const v = vars[k];
    if (v === undefined || v === null || v === "") return "-";
    return String(v).slice(0, VAR_MAX);
  });
}

export function missingVars(code: TemplateCode, payload: Record<string, unknown>): string[] {
  return TEMPLATES[code].vars.filter((v) => payload[v] === undefined || payload[v] === null);
}

export function render(code: TemplateCode, payload: Record<string, unknown>) {
  const t = TEMPLATES[code];
  return { kakaoText: fill(t.kakao, payload), emailSubject: fill(t.emailSubject, payload), emailText: fill(t.emailText, payload) };
}

/** "2026-12-02 14:05" in Asia/Seoul */
export function formatKst(d: Date): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
