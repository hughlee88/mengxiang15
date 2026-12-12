"use client";

/**
 * Shared pieces of the real-estate settlement screens (Korean staff UI): money / rate formatting, labels, the fee card
 * (중개보수 계산 설명 + 배분 몫) used by the contract page, the admin settlement page and the preview.
 * Money: integer won → "1,234,567원". Rates: basis points → "0.4%".
 */
import type { ReactNode } from "react";
import { fmtDateTime } from "./labels";

// ───────────────────────────── formatting ─────────────────────────────

const commas = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** 1234567 → "1,234,567원" (integer won); null → "—" */
export function won(v: number | null | undefined): string {
  if (v === null || v === undefined) return "—";
  const neg = v < 0;
  return `${neg ? "-" : ""}${commas(String(Math.abs(Math.trunc(v))))}원`;
}

/** 40 → "0.4%", 125 → "1.25%" (integer arithmetic only) */
export function pctBp(bp: number | null | undefined): string {
  if (bp === null || bp === undefined) return "—";
  const whole = Math.trunc(bp / 100);
  const frac = String(bp % 100).padStart(2, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}%` : `${whole}%`;
}

/** bp → editable percent string ("0.4"); "" for null */
export function bpToInput(bp: number | null | undefined): string {
  return bp === null || bp === undefined ? "" : pctBp(bp).replace(/%$/, "");
}

/** "12.5" / "12.5%" → 1250 bp (max 2 decimals, 0–100%); null when invalid */
export function parsePct(v: string): number | null {
  const s = v.trim().replace(/%$/, "").trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const [a, b = ""] = s.split(".");
  const bp = Number(a) * 100 + Number((b + "00").slice(0, 2));
  return bp > 10000 ? null : bp;
}

/** digits only (money inputs) */
export const digitsOnly = (s: string) => s.replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 15);
export const withCommas = (d: string) => commas(d);

export const kstToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
export const kstThisMonth = () => kstToday().slice(0, 7);
export function prevMonth(m: string) {
  const y = Number(m.slice(0, 4));
  const mo = Number(m.slice(5, 7));
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, "0")}`;
}
export const fmtKst = (iso: string | null | undefined) => (iso ? fmtDateTime(iso) : "—");

// ───────────────────────────── labels ─────────────────────────────

export const DEAL_KO: Record<string, string> = { LEASE: "임대차", SALE: "매매·교환" };
export const SIDE_KO: Record<string, string> = { TENANT: "임차인 측", LANDLORD: "임대인 측", BUYER: "매수인 측", SELLER: "매도인 측", AD_FEE: "광고료" };
export const AD_METHOD_KO: Record<string, string> = { TRANSFER: "계좌 이체", CASH: "현금", OTHER: "기타" };
export const CLASS_KO: Record<string, string> = { HOUSING: "주택", OFFICETEL: "오피스텔(주거용 요건 충족)", OTHER: "그 외(토지·상가 등)" };
export const RESOLVER_KO: Record<string, string> = {
  OFFICE: "매물의 중개사무소",
  ATTRIBUTED_STORE: "귀속 QR 매장",
  ASSIGNED_INTERPRETER: "배정된 통역원",
  PRODUCT_SUPPLIER: "상품 공급자(판매자·여행사·광고주)",
  PLATFORM: "플랫폼(지급 없음)",
  MANUAL: "건별 지정 계정",
};
export const ACCOUNT_KIND_KO: Record<string, string> = { OFFICE: "중개사무소", STORE: "QR 매장", USER: "사용자", AGENCY: "여행사", PARTNER: "제휴 상점" };
export const COLLECTED_KO: Record<string, string> = { BOTH: "양쪽 모두", TENANT: "임차인만", LANDLORD: "임대인만", BUYER: "매수인만", SELLER: "매도인만" };

export type ShareStatus = "ESTIMATED" | "PAYABLE" | "IN_PAYOUT" | "PAID" | "RETAINED" | "UNRESOLVED";
export const SHARE_STATUS_KO: Record<ShareStatus, string> = {
  ESTIMATED: "예상",
  PAYABLE: "지급 대상",
  IN_PAYOUT: "지급 중",
  PAID: "지급 완료",
  RETAINED: "플랫폼 보유",
  UNRESOLVED: "받을 계정 없음",
};
export const SHARE_STATUS_BD: Record<ShareStatus, string> = {
  ESTIMATED: "draft",
  PAYABLE: "pending",
  IN_PAYOUT: "pending",
  PAID: "approved",
  RETAINED: "",
  UNRESOLVED: "miss",
};
export const STATUS_ORDER: ShareStatus[] = ["ESTIMATED", "PAYABLE", "IN_PAYOUT", "PAID", "RETAINED", "UNRESOLVED"];

export const FEE_STATUS_KO: Record<string, string> = {
  OK: "계산 완료",
  RULES_MISSING: "배분 규칙 없음",
  BRACKET_MISSING: "요율 구간 없음",
};

export function StatusBadge({ status }: { status: ShareStatus }) {
  return <span className={`bd ${SHARE_STATUS_BD[status] ?? ""}`}>{SHARE_STATUS_KO[status] ?? status}</span>;
}

// ───────────────────────────── fee card ─────────────────────────────

export interface FeeShareView {
  key: string;
  partyName: string;
  accountName?: string | null;
  accountKind?: string | null;
  accountId?: string | null;
  ratioBp: number;
  amount: number;
  isRemainder?: boolean;
  note?: string | null;
  status?: ShareStatus;
  payout?: { month: string; status: string; dueDate: string; paidAt: string | null } | null;
}

export interface FeeView {
  side: string;
  status: string;
  /** 참고용 중개보수 (광고료 계약): never split */
  reference?: boolean;
  /** reference fee of a 협의 bracket without an agreed rate: computed at the bracket maximum */
  atMaxReference?: boolean;
  source?: string;
  transactionAmount?: number | null;
  maxRateBp: number | null;
  agreedRateBp: number | null;
  rateAppliedBp: number | null;
  negotiable: boolean;
  capAmount: number | null;
  capApplied: boolean;
  feeAmount: number | null;
  brokerVatAmount: number | null;
  lines: string[];
  shares: FeeShareView[] | null;
}

/** persisted fee (contract-settlement serializeFee) → FeeView */
export interface PersistedShare {
  id: string;
  partyTypeId: string;
  partyCode: string;
  partyName: string;
  accountKind: string | null;
  accountId: string | null;
  accountName: string | null;
  ratioBp: number;
  amount: number;
  isRemainder: boolean;
  note: string | null;
  status: ShareStatus;
  payout: { id: string; month: string; status: string; dueDate: string; paidAt: string | null } | null;
}
export interface PersistedFee {
  id: string;
  side: string;
  status: string;
  reference?: boolean;
  atMaxReference?: boolean;
  source: string;
  propertyClass: string;
  transactionAmount: number;
  basis: Record<string, unknown> | null;
  maxRateBp: number | null;
  agreedRateBp: number | null;
  rateAppliedBp: number | null;
  negotiable: boolean;
  capAmount: number | null;
  capApplied: boolean;
  feeAmount: number;
  brokerVatAmount: number | null;
  lines: string[];
  splits: PersistedShare[];
}
export function persistedFeeView(f: PersistedFee): FeeView {
  return {
    ...f,
    shares: f.splits.map((s) => ({
      key: s.id, partyName: s.partyName, accountName: s.accountName, accountKind: s.accountKind, accountId: s.accountId, ratioBp: s.ratioBp,
      amount: s.amount, isRemainder: s.isRemainder, note: s.note, status: s.status, payout: s.payout,
    })),
  };
}

function accountLabel(s: FeeShareView) {
  if (s.accountName) return s.accountName;
  if (s.accountKind && s.accountId) return `${ACCOUNT_KIND_KO[s.accountKind] ?? s.accountKind} ${s.accountId}`;
  if (s.note === "UNRESOLVED_TO_PLATFORM") return "받을 계정 없음 → 플랫폼 귀속";
  return "—";
}

/**
 * One paying side: amounts, Korean explanation lines, and (when given) the split shares. Side AD_FEE (광고료): ad fee,
 * VAT and the split. Reference fees (광고료 계약의 참고용 중개보수): amounts only, no split.
 */
export function FeeCard({ f, sharesTitle, showShares = true, extra }: { f: FeeView; sharesTitle?: string; showShares?: boolean; extra?: ReactNode }) {
  const withStatus = !!f.shares?.some((s) => s.status);
  const ad = f.side === "AD_FEE";
  return (
    <div className="rs-fee">
      <div className="rs-fee-h">
        <b>{ad ? "광고료 (부가세 별도)" : `${SIDE_KO[f.side] ?? f.side} 중개보수`}</b>
        {f.reference ? <span className="bd">참고용 · 배분 안 함</span> : <span className={`bd ${f.status === "OK" ? "approved" : "miss"}`}>{FEE_STATUS_KO[f.status] ?? f.status}</span>}
        {f.reference && f.status !== "OK" && <span className="bd miss">{FEE_STATUS_KO[f.status] ?? f.status}</span>}
        {f.source === "OVERRIDE" && <span className="bd pending">운영자 예외</span>}
        {f.negotiable && <span className="bd">협의 구간</span>}
        {f.atMaxReference && <span className="bd pending">상한 기준 참고</span>}
        {f.capApplied && <span className="bd mt">한도액 적용</span>}
      </div>
      {ad ? (
        <dl className="rs-kv">
          <dt>광고료 (부가세 제외)</dt>
          <dd className="money"><b>{won(f.feeAmount)}</b></dd>
          <dt>부가세</dt>
          <dd className="money">{won(f.brokerVatAmount ?? 0)}</dd>
          <dt>합계 (중개사가 내는 금액)</dt>
          <dd className="money">{won((f.feeAmount ?? 0) + (f.brokerVatAmount ?? 0))}</dd>
        </dl>
      ) : (
      <dl className="rs-kv">
        {f.transactionAmount != null && (
          <>
            <dt>거래금액</dt>
            <dd className="money">{won(f.transactionAmount)}</dd>
          </>
        )}
        <dt>적용 요율</dt>
        <dd>
          {pctBp(f.rateAppliedBp)}
          {f.maxRateBp !== null && <span className="fine"> (상한 {pctBp(f.maxRateBp)}{f.agreedRateBp !== null ? ` · 합의 ${pctBp(f.agreedRateBp)}` : ""})</span>}
        </dd>
        <dt>한도액</dt>
        <dd className="money">{f.capAmount !== null ? won(f.capAmount) : "없음"}{f.capApplied ? " · 적용됨" : ""}</dd>
        <dt>중개보수 (부가세 제외)</dt>
        <dd className="money"><b>{won(f.feeAmount)}</b></dd>
        <dt>부가세</dt>
        <dd className="money">{f.brokerVatAmount !== null ? `${won(f.brokerVatAmount)} (별도 수령 · 표시만, 배분 안 함)` : "별도 수령 안 함"}</dd>
      </dl>
      )}
      {f.lines.length > 0 && (
        <details className="rs-lines" open>
          <summary>계산 설명</summary>
          <ol>{f.lines.map((l, i) => <li key={i}>{l}</li>)}</ol>
        </details>
      )}
      {showShares && f.shares && !f.reference && (
        <div className="tblwrap" style={{ marginTop: 8 }}>
          <table className="tbl">
            <caption className="rs-cap">{sharesTitle ?? "배분"}</caption>
            <thead>
              <tr>
                <th scope="col">당사자</th>
                <th scope="col">받는 계정</th>
                <th scope="col">비율</th>
                <th scope="col">금액</th>
                {withStatus && <th scope="col">상태</th>}
                {withStatus && <th scope="col">지급</th>}
              </tr>
            </thead>
            <tbody>
              {f.shares.length === 0 && (
                <tr><td colSpan={withStatus ? 6 : 4} className="fine">배분 행이 없습니다.</td></tr>
              )}
              {f.shares.map((s) => (
                <tr key={s.key}>
                  <td>{s.partyName}{s.isRemainder ? <span className="fine"> (끝수 포함)</span> : null}</td>
                  <td>{accountLabel(s)}</td>
                  <td className="money">{pctBp(s.ratioBp)}</td>
                  <td className="money">{won(s.amount)}</td>
                  {withStatus && <td className="nw">{s.status ? <StatusBadge status={s.status} /> : null}</td>}
                  {withStatus && <td className="fine">{payoutLabel(s.payout)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {extra}
    </div>
  );
}

export function payoutLabel(p: { month: string; status: string; dueDate: string; paidAt: string | null } | null | undefined) {
  if (!p) return "—";
  if (p.status === "PAID") return `${p.month} 결산 · 지급 ${p.paidAt ? fmtKst(p.paidAt) : ""}`;
  return `${p.month} 결산 · 지급 기한 ${p.dueDate}`;
}

/** Simple tab bar (buttons, aria-pressed) */
export function RsTabs<T extends string>({ tabs, value, onChange, label }: { tabs: [T, string][]; value: T; onChange: (t: T) => void; label: string }) {
  return (
    <div className="rs-tabs" role="group" aria-label={label}>
      {tabs.map(([k, t]) => (
        <button key={k} type="button" className="pill" aria-pressed={value === k} onClick={() => onChange(k)}>{t}</button>
      ))}
    </div>
  );
}
