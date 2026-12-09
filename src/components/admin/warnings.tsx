"use client";

/**
 * One place that turns backend warning codes into Korean sentences for the staff screens (계약 확인, 정산, 설정, 상품 배분…).
 * Codes: PAYEE_UNRESOLVED:<party code | side>, UNRESOLVED_TO_PLATFORM:<side>:<party code>, SALE_RULES_MISSING,
 * LEASE_RULES_MISSING, RULES_MISSING:<side>, FEE_BRACKET_MISSING:<side>, BRACKET_MISSING:<side>,
 * OVERRIDE_FEE_ABOVE_MAX:<side>, LEGACY_OVERRIDE_NOT_CARRIED, FEE_SPLIT_EXCEEDS_PRICE, TEMPLATE_FIXED_EXCEEDS_PRICE,
 * PARTY_TYPE_IN_CURRENT_RULES, PURCHASE_INFO_MISSING, NEGATIVE_MARGIN, PURCHASE_COST_MISSING. Party types are shown by their Korean name (never the raw code); unknown codes get a
 * generic Korean sentence with the code in small text.
 */
import { SIDE_KO } from "./SettlementCommon";

/** Korean names of the seeded party types — used when the screen has no party-type list of its own. */
const DEFAULT_PARTY_KO: Record<string, string> = {
  BROKER: "공인중개사", PLATFORM: "플랫폼", STORE: "QR매장", INTERPRETER: "통역원", SUPPLIER: "판매자·여행사·광고주",
};

export interface WarnCtx {
  /** party type code → Korean name (from the screen's party-type data); seeded names are the fallback */
  partyNames?: Record<string, string>;
  /** short label (badges in tables) instead of a full sentence */
  short?: boolean;
}

export interface WarnMsg { text: string; /** set for codes this helper does not know — show it in small text */ code?: string }

const GENERIC = "확인이 필요한 경고가 있습니다.";

function partyKo(code: string | undefined, ctx: WarnCtx) {
  if (!code) return "당사자";
  return ctx.partyNames?.[code] ?? DEFAULT_PARTY_KO[code] ?? "기타 당사자";
}
const sideKo = (side: string | undefined) => (side ? (SIDE_KO[side] ?? "") : "");
const isSide = (s: string | undefined) => !!s && s in SIDE_KO;

export function warnMsg(w: string, ctx: WarnCtx = {}): WarnMsg {
  const [code, a, b] = w.split(":");
  const short = !!ctx.short;
  const sk = sideKo(a);
  const pre = sk ? `${sk} ` : "";
  switch (code) {
    case "SALE_RULES_MISSING":
      return { text: short ? "매매 배분 규칙 없음" : "매매 배분 규칙이 아직 설정되지 않았습니다. '설정'에서 매매 배분 규칙을 입력해야 지급액이 계산됩니다." };
    case "LEASE_RULES_MISSING":
      return { text: short ? "임대 배분 규칙 없음" : "임대 배분 규칙이 비어 있습니다. '설정'에서 임대 배분 규칙을 입력해야 지급액이 계산됩니다." };
    case "RULES_MISSING":
      return { text: short ? `${pre}배분 규칙 없음` : `${pre}중개보수의 배분 규칙이 없어 아직 지급되지 않습니다. '설정'에서 규칙을 입력한 뒤 정산 화면에서 '현재 규칙 적용'을 누르세요.` };
    case "FEE_BRACKET_MISSING":
    case "BRACKET_MISSING":
      return { text: short ? `${pre}요율 구간 없음` : `${pre}적용할 요율 구간이 없어 중개보수가 0원입니다. 정산 화면에서 예외로 금액을 입력하세요.` };
    case "UNRESOLVED_TO_PLATFORM": {
      const p = partyKo(b, ctx);
      return { text: short ? `${pre}${p} 몫 플랫폼 귀속` : `${pre}${p} 몫은 받을 ${b === "STORE" ? "매장" : "계정"}이 없어 플랫폼에 귀속되었습니다.` };
    }
    case "PAYEE_UNRESOLVED":
      if (isSide(a)) return { text: short ? `${pre}받을 계정 없음` : `${pre}배분 몫 중 받을 계정이 정해지지 않은 것이 있습니다. 정산 화면에서 받을 계정을 지정하세요.` };
      return { text: short ? `${partyKo(a, ctx)} 받을 계정 없음` : `${partyKo(a, ctx)} 몫을 받을 계정을 자동으로 정하지 못했습니다. 정산 때 운영자가 받을 계정을 지정해야 합니다.` };
    case "OVERRIDE_FEE_ABOVE_MAX":
      return { text: short ? `${pre}법정 상한 초과` : `${pre}직접 입력한 중개보수가 법정 상한을 넘습니다. 금액을 다시 확인하세요 (저장은 되었습니다).` };
    case "LEGACY_OVERRIDE_NOT_CARRIED":
      return { text: short ? "예외 배분 미이전" : "이전 계약에 있던 건별 예외 배분은 새 계약으로 옮겨지지 않았습니다. 필요하면 정산 화면에서 다시 입력하세요." };
    case "FEE_SPLIT_EXCEEDS_PRICE":
      return { text: short ? "배분 합계가 판매가 초과" : "현재 판매가 기준으로 배분 합계(비율 적용액 + 정액)가 판매가를 넘습니다. 배분 표를 고치거나 가격을 확인하세요." };
    case "TEMPLATE_FIXED_EXCEEDS_PRICE":
      return { text: short ? "템플릿 정액이 판매가 초과" : "기본 템플릿의 정액 배분이 판매가를 넘습니다. 배분 표를 확인하세요." };
    case "PURCHASE_INFO_MISSING":
      return { text: short ? "매입가 미입력" : "플랫폼 매입 상품의 공급자(또는 자체 재고)와 매입가가 아직 없습니다. 저장은 되었지만, 이대로 주문되면 매입가 없이 기록되어 정산에서 '매입가 미입력'으로 표시됩니다." };
    case "NEGATIVE_MARGIN":
      return { text: short ? "역마진" : "매입가가 판매가보다 높습니다 (매출이익이 마이너스). 금액을 다시 확인하세요 (저장은 되었습니다)." };
    case "PURCHASE_COST_MISSING":
      return { text: short ? "매입가 미입력" : "이 상품은 매입가가 입력되지 않아 주문에 매입가 없이 기록되었습니다. 정산에서 '매입가 미입력'으로 표시되며 매출이익에 들어가지 않습니다." };
    case "PARTY_TYPE_IN_CURRENT_RULES":
      return { text: short ? "현재 규칙에서 사용 중" : "이 유형은 지금 적용 중인 배분 규칙에 들어 있습니다. 새 계약에 쓰지 않으려면 '배분 규칙'에서 이 행을 빼고 새 버전을 만드세요." };
    default:
      return { text: short ? "확인 필요" : GENERIC, code: w };
  }
}

/**
 * Removes warnings that another warning in the list already explains: PAYEE_UNRESOLVED:<party> is dropped when the
 * same party's share went to the platform (UNRESOLVED_TO_PLATFORM:<side>:<party>). Duplicates are removed.
 */
export function normalizeWarnings(ws: readonly string[]): string[] {
  const toPlatform = new Set(ws.filter((w) => w.startsWith("UNRESOLVED_TO_PLATFORM:")).map((w) => w.split(":")[2]));
  const out = ws.filter((w) => {
    const [code, a] = w.split(":");
    return !(code === "PAYEE_UNRESOLVED" && !isSide(a) && toPlatform.has(a));
  });
  return [...new Set(out)];
}

/** plain text (for one-line messages): unknown codes get the code in parentheses */
export function warnText(w: string, ctx: WarnCtx = {}): string {
  const m = warnMsg(w, ctx);
  return m.code ? `${m.text} (${m.code})` : m.text;
}

/** normalized list → plain text sentences joined by a space */
export function warnsText(ws: readonly string[], ctx: WarnCtx = {}): string {
  return normalizeWarnings(ws).map((w) => warnText(w, ctx)).join(" ");
}

/** One warning: Korean text, unknown code in small text. */
export function WarnText({ w, ctx }: { w: string; ctx?: WarnCtx }) {
  const m = warnMsg(w, ctx);
  return (
    <>
      {m.text}
      {m.code && <small className="fine"> ({m.code})</small>}
    </>
  );
}
