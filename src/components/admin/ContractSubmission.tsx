"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { formatWon } from "@/lib/money";
import { api, ApiErr } from "./api";
import { ErrorBox } from "./ErrorBox";
import { fmtTime } from "./RawAssets";
import { fmtDateTime } from "./labels";
import { kstLocalInput, kstLocalToIso } from "./OrderLabels";
import { normalizeWarnings, WarnText } from "./warnings";
import { AD_METHOD_KO, FeeCard, SIDE_KO, CLASS_KO, COLLECTED_KO, kstToday, parsePct, pctBp, bpToInput, persistedFeeView, won, type FeeView, type PersistedFee } from "./SettlementCommon";
import { useMe } from "./StaffShell";
import { formatBytes, uploadErrorKo, uploadRawFile, type RawAsset } from "./upload";

interface Submission {
  id: string;
  inquiryId: string;
  listingId: string;
  dealKind: "LEASE" | "SALE";
  contractDate: string;
  deposit: number | null;
  monthlyRent: number | null;
  annualRent: number | null;
  salePrice: number | null;
  officetelQualified: boolean | null;
  agreedRateBp: Partial<Record<Side, number>>;
  feeCollectedFrom: Collected;
  brokerVatIncluded: boolean;
  leaseStart: string | null;
  leaseEnd: string | null;
  paymentCompletedAt: string | null;
  /** 광고료 (부가세 별도); null = 이전 방식 계약 */
  adFeeAmount: number | null;
  adFeeReceipt: AdFeeReceipt | null;
  document: RawAsset | null;
  note: string;
  status: "SUBMITTED" | "CONFIRMED" | "REJECTED";
  reviewedBy: string | null;
  reviewedAt: string | null;
  rejectReason: string | null;
  contractId: string | null;
  payable: boolean;
  editable: boolean;
  updatedAt: string;
}
interface AdFeeReceipt { receivedOn: string; amount: number; method: string; reference: string | null; recordedBy: string | null; recordedAt: string | null; settleMonth: string }
type Side = "TENANT" | "LANDLORD" | "BUYER" | "SELLER";
type Collected = Side | "BOTH";
interface PreviewShare { partyTypeId: string; partyCode: string | null; partyName: string | null; ratioBp: number; amount: number; isRemainder: boolean; accountKind: string | null; accountId: string | null; accountName?: string | null; note: string | null }
interface PreviewSide {
  side: Side; status: string; maxRateBp: number | null; agreedRateBp: number | null; rateAppliedBp: number | null; negotiable: boolean; atMaxReference?: boolean;
  capAmount: number | null; capApplied: boolean; feeAmount: number; brokerVatAmount: number | null; lines: string[]; shares: PreviewShare[] | null;
}
interface AdFeePreview { amount: number; vatBp: number; vatAmount: number; total: number; splitBp?: { STORE: number; INTERPRETER: number }; shares: PreviewShare[] | null }
interface Preview { feeRuleVersion: number; propertyClass: string; paySides: Side[]; transactionAmount: number; basis: Record<string, unknown>; sides: PreviewSide[]; adFee?: AdFeePreview | null }
type PreviewOrError = Preview | { error: { code: string; message: string; details: unknown } };
interface OfficetelHint { suggested: boolean | null; areaM2: string | null; maxAreaM2: number | null }
interface ContractInfo { id: string; feeRuleVersion: number; createdAt: string; supersedesId: string | null; confirmNote: string | null }
interface View {
  inquiryId: string; listingId: string; listingNo: string; submission: Submission | null; contract?: ContractInfo | null;
  settlement?: PersistedFee[] | null; feePreview?: PreviewOrError | null; officetel?: OfficetelHint | null;
  /** office 과세 유형 → default of brokerVatIncluded for a new submission (일반과세자 true, 간이과세자 / 미입력 false) */
  officeVatType?: "GENERAL" | "SIMPLIFIED" | null; brokerVatDefault?: boolean;
  /** listing status (approved = 공개 중) */
  listingStatus?: string;
  /** today's VAT rate + rounding for the live 광고료 display */
  adFeeConfig?: { vatBp: number; rounding: { mode: string; unit: number } };
}

const PAYER_SIDES: Record<"LEASE" | "SALE", Side[]> = { LEASE: ["TENANT", "LANDLORD"], SALE: ["BUYER", "SELLER"] };
const paySidesOf = (deal: "LEASE" | "SALE", from: Collected): Side[] => (from === "BOTH" ? PAYER_SIDES[deal] : PAYER_SIDES[deal].includes(from) ? [from] : []);

function previewView(sd: PreviewSide): FeeView {
  return {
    ...sd,
    shares: sd.shares
      ? sd.shares.map((x, i) => ({ key: `${x.partyTypeId}-${i}`, partyName: x.partyName ?? x.partyCode ?? x.partyTypeId, accountName: x.accountName ?? null, accountKind: x.accountKind, accountId: x.accountId, ratioBp: x.ratioBp, amount: x.amount, isRemainder: x.isRemainder, note: x.note }))
      : null,
  };
}

/** 참고용 중개보수 (rules in force now) — never split (owner decision 2026-12-12). */
function FeePreviewBox({ p, title }: { p: Preview; title?: string }) {
  const total = p.sides.reduce((a, x) => a + x.feeAmount, 0);
  const vat = p.sides.reduce((a, x) => a + (x.brokerVatAmount ?? 0), 0);
  return (
    <div className="rs-preview" aria-live="polite">
      <h3 style={{ marginTop: 0 }}>{title ?? "이 앱이 계산한 중개보수 (참고)"} <span className="lock">요율표 v{p.feeRuleVersion} 기준 · 배분하지 않음</span></h3>
      <p className="fine" style={{ margin: "0 0 6px" }}>고객과 정한 중개보수를 참고해 광고료를 정하세요. 중개보수는 중개사가 고객과 직접 정산합니다.</p>
      <p className="badges" style={{ margin: "0 0 8px" }}>
        <span className="bd">{CLASS_KO[p.propertyClass] ?? p.propertyClass}</span>
        <span className="bd">거래금액 {won(p.transactionAmount)}</span>
        <span className="bd approved">참고 중개보수 합계 {won(total)}</span>
        {vat > 0 && <span className="bd">부가세 별도 {won(vat)}</span>}
        {p.sides.some((sd) => sd.atMaxReference) && <span className="bd pending">상한 기준 참고 (합의 요율 미입력)</span>}
      </p>
      <div className="rs-grid">
        {p.sides.map((sd) => <FeeCard key={sd.side} f={{ ...previewView(sd), reference: true }} />)}
      </div>
    </div>
  );
}

/** 광고료 split preview (ADMIN): QR 매장 / 통역원 / 플랫폼 with the payees resolved now */
function AdFeeSplitPreview({ a }: { a: AdFeePreview }) {
  return (
    <div className="rs-preview" aria-live="polite">
      <h3 style={{ marginTop: 0 }}>광고료 배분 미리보기 <span className="lock">지금 설정 기준 · 확인 시점 값으로 고정</span></h3>
      <p className="badges" style={{ margin: "0 0 8px" }}>
        <span className="bd approved">광고료 {won(a.amount)}</span>
        <span className="bd">부가세 {won(a.vatAmount)}</span>
        <span className="bd">합계 {won(a.total)}</span>
      </p>
      {a.shares && (
        <div className="tblwrap">
          <table className="tbl">
            <caption className="rs-cap">부가세를 뺀 광고료 {won(a.amount)}의 배분</caption>
            <thead><tr><th scope="col">받는 곳</th><th scope="col">받는 계정</th><th scope="col">비율</th><th scope="col">금액</th></tr></thead>
            <tbody>
              {a.shares.map((x, i) => (
                <tr key={`${x.partyTypeId}-${i}`}>
                  <td>{x.partyName ?? x.partyCode}{x.isRemainder ? <span className="fine"> (끝수)</span> : null}</td>
                  <td>{x.accountName ?? (x.note === "UNRESOLVED_TO_PLATFORM" ? "없음 → 플랫폼" : x.accountKind ? x.accountId : "플랫폼")}</td>
                  <td className="money">{pctBp(x.ratioBp)}</td>
                  <td className="money">{won(x.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** 광고료 VAT with the given rate and rounding (display only — the server computes the stored figure) */
function vatOf(amount: number, cfg: View["adFeeConfig"]): number {
  if (!cfg) return 0;
  const raw = BigInt(amount) * BigInt(cfg.vatBp);
  const unit = BigInt(Math.max(1, cfg.rounding.unit)) * BigInt(10000);
  const q = raw / unit;
  const r = raw % unit;
  const up = cfg.rounding.mode === "CEIL" ? r > BigInt(0) : cfg.rounding.mode === "ROUND" ? r * BigInt(2) >= unit : false;
  return Number((q + (up ? BigInt(1) : BigInt(0))) * BigInt(Math.max(1, cfg.rounding.unit)));
}

const STATUS_KO: Record<Submission["status"], string> = { SUBMITTED: "운영자 확인 대기", CONFIRMED: "운영자 확인 완료", REJECTED: "반려됨 · 수정 후 다시 제출" };
const STATUS_BD: Record<Submission["status"], string> = { SUBMITTED: "pending", CONFIRMED: "approved", REJECTED: "miss" };
const FIELD_KO: Record<string, string> = {
  adFeeAmount: "광고료", deposit: "보증금", monthlyRent: "월세", annualRent: "연세", salePrice: "매매가", leaseStart: "임대 시작일", leaseEnd: "임대 종료일", contractDate: "계약일",
};

/** 4 choices on screen → backend dealKind LEASE (월세·연세·전세: 전세 = 월세 없음) / SALE */
type Kind = "monthly" | "annual" | "jeonse" | "sale";
const KIND_KO: Record<Kind, string> = { monthly: "월세", annual: "연세", jeonse: "전세", sale: "매매" };
const kindOf = (s: Submission): Kind => (s.dealKind === "SALE" ? "sale" : s.annualRent ? "annual" : s.monthlyRent ? "monthly" : "jeonse");

const digits = (s: string) => s.replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 15);
const withCommas = (d: string) => d.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const moneyStr = (v: number | null) => (v === null ? "" : String(v));

/** ISO → value for <input type="datetime-local"> (Korea time) */
const toLocalInput = (iso: string | null) => (iso ? kstLocalInput(new Date(iso)) : "");
/** datetime-local value (Korea time) → ISO */
const fromLocalInput = (v: string) => kstLocalToIso(v) ?? null;

/** Digits-only money input; shows thousand separators and the ₩ amount below. */
function MoneyInput({ id, label, value, onChange, required, disabled }: { id: string; label: string; value: string; onChange: (d: string) => void; required?: boolean; disabled?: boolean }) {
  return (
    <label htmlFor={id}>
      {label}{required ? " *" : ""}
      <input
        id={id}
        className="money"
        inputMode="numeric"
        autoComplete="off"
        value={withCommas(value)}
        disabled={disabled}
        aria-required={required || undefined}
        onChange={(e) => onChange(digits(e.target.value))}
      />
      {value && <span className="fine">{formatWon(BigInt(value))}</span>}
    </label>
  );
}

export function ContractSubmissionPage({ inquiryId }: { inquiryId: string }) {
  const me = useMe();
  const [v, setV] = useState<View | null>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setV(await api<View>(`/api/inquiries/${encodeURIComponent(inquiryId)}/contract-submission`));
    } catch (e) {
      setLoadErr(e);
    }
  }, [inquiryId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
  }, [load]);

  if (loadErr) {
    return (
      <>
        <h1 style={{ fontSize: 20 }}>계약 내용</h1>
        <ErrorBox error={loadErr instanceof ApiErr && loadErr.status === 404 ? new Error("문의를 찾을 수 없거나 볼 수 있는 권한이 없습니다.") : loadErr} />
        <Link className="mini" href="/admin/inquiries">상담 목록으로</Link>
      </>
    );
  }
  if (!v) return <div className="empty" role="status">불러오는 중…</div>;
  const s = v.submission;
  const isBroker = me.permissions.includes("contract:submit");
  const isAdmin = me.permissions.includes("contract:review");

  const onSaved = (next: Submission, msg: string, w: string[] = []) => {
    setV({ ...v, submission: next });
    setOkMsg(msg);
    setWarnings(w);
    void load(); // 확인 후 계약·규칙 버전 정보를 다시 받아 온다
  };

  return (
    <div className="upwrap">
      <p style={{ margin: "0 0 6px" }}><Link className="mini" href={`/admin/inquiries/${v.inquiryId}`}>← 상담 상세</Link></p>
      <h1 style={{ fontSize: 20, margin: "2px 0 8px" }}>계약 내용 · 계약서 사본</h1>
      <p className="badges" style={{ margin: "0 0 12px" }}>
        <span className="bd">물건 번호 <b translate="no">{v.listingNo}</b></span>
        {s ? <span className={`bd ${STATUS_BD[s.status]}`}>{STATUS_KO[s.status]}</span> : <span className="bd">아직 제출 안 함</span>}
        {s?.payable && <span className="bd approved">{s.adFeeAmount !== null ? "광고료 입금 확인 · 배분 지급 대상" : "정산 지급 대상 (계약 확인 + 대금 집행 완료)"}</span>}
        {s?.status === "CONFIRMED" && s.adFeeAmount !== null && !s.adFeeReceipt && <span className="bd pending">광고료 입금 대기</span>}
        {s?.contractId && <span className="bd">계약 {s.contractId}</span>}
        {v?.contract && (
          <span className="bd" title="확인 시점에 저장된 요율표·광고료 배분 스냅샷">요율표 버전 {v.contract.feeRuleVersion} 적용 · 확인 {fmtDateTime(v.contract.createdAt)}</span>
        )}
        {v?.contract?.confirmNote && <p className="fine">확인 메모: {v.contract.confirmNote}</p>}
      </p>
      {okMsg && <p className="msg-ok" role="status">{okMsg}</p>}
      {warnings.length > 0 && (
        <div className="missing" role="alert">
          <b>확인 시 경고</b>
          <ul>{normalizeWarnings(warnings).map((w) => <li key={w}><WarnText w={w} /></li>)}</ul>
        </div>
      )}
      {s?.status === "REJECTED" && s.rejectReason && (
        <div className="missing" role="alert">
          <b>반려 사유</b>: {s.rejectReason}
          {s.reviewedAt && <span className="fine"> · {fmtTime(s.reviewedAt)}</span>}
        </div>
      )}

      {isBroker && (!s || s.editable) ? (
        <BrokerForm key={s?.updatedAt ?? "new"} view={v} s={s} onSaved={onSaved} />
      ) : s ? (
        <SubmissionView s={s} />
      ) : (
        <p className="empty">담당 공인중개사가 아직 계약 내용을 제출하지 않았습니다.</p>
      )}

      {s && s.status !== "CONFIRMED" && !(isBroker && s.editable) && v.feePreview && (
        <section className="asec" aria-labelledby="s-pv">
          <h2 id="s-pv">광고료 · 참고 중개보수</h2>
          {"error" in v.feePreview ? (
            <div className="missing" role="alert">{v.feePreview.error.message}</div>
          ) : (
            <>
              {v.feePreview.adFee ? <AdFeeSplitPreview a={v.feePreview.adFee} /> : <div className="missing" role="alert">광고료가 입력되지 않았습니다. 반려해서 중개사가 광고료를 입력하게 하세요.</div>}
              <FeePreviewBox p={v.feePreview} title="이 앱이 계산한 중개보수 (참고)" />
            </>
          )}
        </section>
      )}
      {s?.status === "CONFIRMED" && v.settlement && <SettlementSection fees={v.settlement} broker={isBroker && !isAdmin} />}

      {isAdmin && s && (
        <AdminActions
          key={s.updatedAt}
          inquiryId={v.inquiryId}
          s={s}
          locked={!!v.settlement?.some((f) => f.side !== "AD_FEE" && f.splits.some((x) => x.payout))}
          adLocked={!!v.settlement?.some((f) => f.side === "AD_FEE" && f.splits.some((x) => x.payout))}
          adDue={(() => {
            const f = v.settlement?.find((x) => x.side === "AD_FEE");
            return f ? f.feeAmount + (f.brokerVatAmount ?? 0) : null;
          })()}
          onSaved={onSaved}
          reload={load}
        />
      )}
      {isBroker && s?.status === "CONFIRMED" && <p className="fine">운영자가 확인한 계약은 수정할 수 없습니다. 바꿀 내용이 있으면 운영자에게 문의하세요.</p>}
      {s && s.status !== "REJECTED" && (isBroker || isAdmin) && <TakeDown inquiryId={v.inquiryId} listingStatus={v.listingStatus ?? null} onDone={load} />}
    </div>
  );
}

/**
 * 매물 공개 중단 (계약 완료) — BROKER of the office or ADMIN, whoever is first. The listing goes back to 작성 중; the broker
 * can list it again later through the normal approval.
 */
function TakeDown({ inquiryId, listingStatus, onDone }: { inquiryId: string; listingStatus: string | null; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);
  async function go() {
    if (!window.confirm("이 매물을 손님 화면에서 내릴까요? 매물은 '작성 중'으로 돌아가고, 나중에 다시 승인 요청하면 공개할 수 있습니다.")) return;
    setErr(null);
    setBusy(true);
    try {
      const r = await api<{ alreadyDown: boolean }>(`/api/inquiries/${encodeURIComponent(inquiryId)}/contract-submission/take-down`, { method: "POST", json: {} });
      setMsg(r.alreadyDown ? "이미 공개가 중단된 매물입니다." : "매물 공개를 중단했습니다 (작성 중으로 바뀜).");
      onDone();
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
  }
  return (
    <section className="asec" aria-labelledby="s-td">
      <h2 id="s-td">매물 공개</h2>
      {msg && <p className="msg-ok" role="status">{msg}</p>}
      {listingStatus === "approved" ? (
        <>
          <p className="fine" style={{ marginTop: 0 }}>계약이 끝난 매물은 공개를 중단하세요. 중개사와 운영자 중 먼저 누른 사람이 내립니다.</p>
          <button className="mini" disabled={busy} onClick={go}>매물 공개 중단 (계약 완료)</button>
        </>
      ) : (
        !msg && <p className="fine" style={{ margin: 0 }}>이 매물은 지금 공개 중이 아닙니다.</p>
      )}
      <ErrorBox error={err} />
    </section>
  );
}

/**
 * confirmed contract: persisted fees. 광고료 계약: the ad fee (+ ADMIN: its split) and the reference brokerage fees.
 * Legacy contracts: fees + shares (BROKER: own office's shares only).
 */
function SettlementSection({ fees, broker }: { fees: PersistedFee[]; broker: boolean }) {
  const ad = fees.find((f) => f.side === "AD_FEE") ?? null;
  const ref = fees.filter((f) => f.side !== "AD_FEE");
  const total = ref.reduce((a, f) => a + f.feeAmount, 0);
  return (
    <section className="asec" aria-labelledby="s-st">
      <h2 id="s-st">{ad ? "광고료 · 참고 중개보수" : "중개보수 · 정산"} <span className="lock">계약 확인 시점 값으로 확정</span></h2>
      {ad && (
        <div className="rs-grid" style={{ marginBottom: 10 }}>
          <FeeCard f={persistedFeeView(ad)} showShares={!broker} sharesTitle="광고료 배분 (부가세 제외 금액 기준)" />
        </div>
      )}
      <p className="badges" style={{ margin: "0 0 8px" }}>
        <span className="bd approved">{ad ? "참고 중개보수 합계" : "중개보수 합계"} {won(total)}</span>
        {!ad && fees.some((f) => f.status !== "OK") && <span className="bd miss">배분 미완료 항목 있음</span>}
      </p>
      {ref.length === 0 && <p className="fine">계산된 중개보수가 없습니다.</p>}
      <div className="rs-grid">
        {ref.map((f) => <FeeCard key={f.id} f={persistedFeeView(f)} sharesTitle={broker ? `${SIDE_KO[f.side] ?? f.side} · 우리 사무소 몫` : `${SIDE_KO[f.side] ?? f.side} 배분`} />)}
      </div>
      <p className="fine">
        {ad
          ? "중개보수는 참고용이며 배분하지 않습니다. 광고료는 운영자가 입금을 확인하면 QR 매장·통역원 몫이 지급 대상이 됩니다 (정산 월 = 입금 확인일이 속한 달)."
          : "상태: 예상(대금 집행 전) → 지급 대상(대금 집행 완료) → 지급 중(월 결산) → 지급 완료. 플랫폼 보유 몫은 지급하지 않습니다."}
      </p>
    </section>
  );
}

function SubmissionView({ s }: { s: Submission }) {
  const kind: Kind = kindOf(s);
  const rows: [string, string][] = [
    ["거래 종류", KIND_KO[kind]],
    ["계약일", s.contractDate],
    ...(s.dealKind === "LEASE"
      ? ([
          ["보증금", formatWon(s.deposit)],
          ...(kind === "monthly" ? ([["월세", formatWon(s.monthlyRent)]] as [string, string][]) : []),
          ...(kind === "annual" ? ([["연세", formatWon(s.annualRent)]] as [string, string][]) : []),
          ["임대 기간", `${s.leaseStart ?? "-"} ~ ${s.leaseEnd ?? "-"}`],
        ] as [string, string][])
      : ([["매매가", formatWon(s.salePrice)]] as [string, string][])),
    ...(s.officetelQualified !== null ? ([["오피스텔 주거용 요건", s.officetelQualified ? "충족" : "충족하지 않음"]] as [string, string][]) : []),
    ["중개보수를 받는 쪽", COLLECTED_KO[s.feeCollectedFrom] ?? s.feeCollectedFrom],
    ...(Object.entries(s.agreedRateBp).map(([k, bp]) => [`${SIDE_KO[k] ?? k} 합의 요율`, pctBp(bp)]) as [string, string][]),
    ["부가세", s.brokerVatIncluded ? "별도 수령" : "별도 수령 안 함"],
    ...(s.adFeeAmount !== null ? ([["광고료 (부가세 별도)", won(s.adFeeAmount)]] as [string, string][]) : []),
    ...(s.adFeeReceipt ? ([["광고료 입금 확인", `${s.adFeeReceipt.receivedOn} · ${won(s.adFeeReceipt.amount)} · ${AD_METHOD_KO[s.adFeeReceipt.method] ?? s.adFeeReceipt.method}`]] as [string, string][]) : []),
    ["대금 집행 완료 (참고)", s.paymentCompletedAt ? fmtTime(s.paymentCompletedAt) : "아직 기록 없음"],
    ["메모", s.note || "-"],
  ];
  return (
    <section className="asec" aria-labelledby="s-cv">
      <h2 id="s-cv">제출된 계약 내용</h2>
      <dl className="kv">
        {rows.map(([k, val]) => (
          <div key={k} style={{ display: "contents" }}>
            <dt>{k}</dt>
            <dd className="money">{val}</dd>
          </div>
        ))}
        <dt>계약서 사본</dt>
        <dd>
          {s.document ? (
            <a className="mini" href={s.document.downloadUrl} download aria-label={`계약서 사본 ${s.document.originalName} 내려받기`}>
              {s.document.originalName} 내려받기 ({formatBytes(s.document.sizeBytes)})
            </a>
          ) : (
            "없음"
          )}
        </dd>
      </dl>
    </section>
  );
}

function BrokerForm({ view, s, onSaved }: { view: View; s: Submission | null; onSaved: (s: Submission, msg: string) => void }) {
  const [kind, setKind] = useState<Kind>(s ? kindOf(s) : "monthly");
  const [annualRent, setAnnualRent] = useState(moneyStr(s?.annualRent ?? null));
  const [officetelQ, setOfficetelQ] = useState<boolean | null>(s?.officetelQualified ?? null); // never pre-selected: the broker chooses explicitly
  const [collected, setCollected] = useState<Collected>(s?.feeCollectedFrom ?? "BOTH");
  const [vatIncl, setVatIncl] = useState(s?.brokerVatIncluded ?? view.brokerVatDefault ?? false);
  const [agreed, setAgreed] = useState<Partial<Record<Side, string>>>(() => Object.fromEntries(Object.entries(s?.agreedRateBp ?? {}).map(([k, bp]) => [k, bpToInput(bp)])));
  /** sides whose bracket is 협의 (negotiable) → max rate (from the preview / AGREED_RATE_REQUIRED) */
  const [negSides, setNegSides] = useState<Partial<Record<Side, number>>>(() => Object.fromEntries(Object.keys(s?.agreedRateBp ?? {}).map((k) => [k, 10000])));
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewErr, setPreviewErr] = useState<{ code: string; message: string } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [contractDate, setContractDate] = useState(s?.contractDate ?? "");
  const [deposit, setDeposit] = useState(moneyStr(s?.deposit ?? null));
  const [monthlyRent, setMonthlyRent] = useState(moneyStr(s?.monthlyRent ?? null));
  const [salePrice, setSalePrice] = useState(moneyStr(s?.salePrice ?? null));
  const [leaseStart, setLeaseStart] = useState(s?.leaseStart ?? "");
  const [leaseEnd, setLeaseEnd] = useState(s?.leaseEnd ?? "");
  const [paid, setPaid] = useState(toLocalInput(s?.paymentCompletedAt ?? null));
  const [note, setNote] = useState(s?.note ?? "");
  const [adFee, setAdFee] = useState(moneyStr(s?.adFeeAmount ?? null));
  const [doc, setDoc] = useState<RawAsset | null>(s?.document ?? null);
  const [up, setUp] = useState<{ name: string; pct: number } | null>(null);
  const [upErr, setUpErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const lease = kind !== "sale";
  const deal: "LEASE" | "SALE" = lease ? "LEASE" : "SALE";
  const paySides = paySidesOf(deal, collected);

  /** request body (shared by submit and preview); agreed rates only for negotiable paying sides with a valid value */
  const body = (() => {
    const agreedRateBp: Partial<Record<Side, number>> = {};
    for (const side of paySides) {
      if (negSides[side] === undefined) continue;
      const bp = parsePct(agreed[side] ?? "");
      if (bp !== null) agreedRateBp[side] = bp;
    }
    return {
      dealKind: deal,
      contractDate,
      deposit: lease ? deposit || null : null,
      monthlyRent: kind === "monthly" ? monthlyRent || null : null,
      annualRent: kind === "annual" ? annualRent || null : null,
      salePrice: lease ? null : salePrice || null,
      leaseStart: lease ? leaseStart || null : null,
      leaseEnd: lease ? leaseEnd || null : null,
      paymentCompletedAt: fromLocalInput(paid),
      documentRawAssetId: doc?.id ?? null,
      note,
      officetelQualified: view.officetel ? officetelQ : null,
      agreedRateBp,
      feeCollectedFrom: collected,
      brokerVatIncluded: vatIncl,
      adFeeAmount: adFee || null,
    };
  })();

  const amountsReady = !!contractDate && (lease ? !!deposit && !!leaseStart && !!leaseEnd && (kind !== "monthly" || !!monthlyRent) && (kind !== "annual" || !!annualRent) : !!salePrice) && (!view.officetel || officetelQ !== null);
  // the ad fee VAT is shown live below (no server round trip), so the ad fee is not part of the preview request
  const previewKey = amountsReady ? JSON.stringify({ ...body, note: "", documentRawAssetId: null, paymentCompletedAt: null, adFeeAmount: null }) : "";
  const adFeeNum = adFee ? Number(adFee) : 0;
  const adVat = adFeeNum > 0 ? vatOf(adFeeNum, view.adFeeConfig) : 0;

  // live 중개보수 미리보기 (debounced; nothing is saved)
  useEffect(() => {
    if (!previewKey) return;
    let live = true;
    const t = setTimeout(async () => {
      setPreviewing(true);
      try {
        const r = await api<Preview>(`/api/inquiries/${encodeURIComponent(view.inquiryId)}/contract-submission/preview`, { method: "POST", json: JSON.parse(previewKey) });
        if (!live) return;
        setPreview(r);
        setPreviewErr(null);
        // keep agreed-rate inputs exactly for the negotiable sides of this result
        // one bracket applies to every side (same transaction amount) → a negotiable bracket means all sides need a rate
        const next: Partial<Record<Side, number>> = {};
        const neg = r.sides.find((sd) => sd.negotiable && sd.maxRateBp !== null);
        if (neg) for (const sd of PAYER_SIDES[deal]) next[sd] = neg.maxRateBp!;
        setNegSides((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
      } catch (e) {
        if (!live) return;
        setPreview(null);
        if (e instanceof ApiErr && e.code === "AGREED_RATE_REQUIRED") {
          // same bracket for every side → show the agreed-rate input of all paying sides at once
          const d = e.details as { side: Side; maxRateBp: number };
          const next = Object.fromEntries(PAYER_SIDES[deal].map((sd) => [sd, d.maxRateBp])) as Partial<Record<Side, number>>;
          setNegSides((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
        }
        setPreviewErr(e instanceof ApiErr ? { code: e.code, message: e.message } : { code: "UNKNOWN", message: String((e as Error)?.message ?? e) });
      }
      if (live) setPreviewing(false);
    }, 450);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [previewKey, view.inquiryId, deal]);

  async function pickDoc(f: File | undefined) {
    if (!f) return;
    setUpErr(null);
    setUp({ name: f.name, pct: 0 });
    try {
      const r = await uploadRawFile(view.listingId, f, (l, t) => setUp({ name: f.name, pct: t ? Math.round((l / t) * 100) : 0 }), { purpose: "contract", kind: "document" }).promise;
      setDoc(r.asset);
    } catch (e) {
      setUpErr(uploadErrorKo(e));
    }
    setUp(null);
  }

  async function submit() {
    setErr(null);
    const missing: string[] = [];
    if (!contractDate) missing.push("계약일");
    if (lease && !deposit) missing.push("보증금");
    if (kind === "monthly" && !monthlyRent) missing.push("월세");
    if (kind === "annual" && !annualRent) missing.push("연세");
    if (view.officetel && officetelQ === null) missing.push("오피스텔 주거용 요건 충족 여부");
    if (!adFee || adFeeNum <= 0) missing.push("광고료");
    for (const side of paySides) if (negSides[side] !== undefined && (agreed[side] ?? "").trim() && parsePct(agreed[side]!) === null) missing.push(`${SIDE_KO[side]} 합의 요율 (숫자로)`);
    if (lease && !leaseStart) missing.push("임대 시작일");
    if (lease && !leaseEnd) missing.push("임대 종료일");
    if (!lease && !salePrice) missing.push("매매가");
    if (missing.length) {
      setErr(new Error(`입력해 주세요: ${missing.join(", ")}`));
      return;
    }
    if (lease && leaseEnd <= leaseStart) {
      setErr(new Error("임대 종료일은 시작일보다 늦어야 합니다."));
      return;
    }
    setBusy(true);
    try {
      const url = `/api/inquiries/${encodeURIComponent(view.inquiryId)}/contract-submission`;
      const next = await api<Submission>(url, { method: s ? "PATCH" : "POST", json: body });
      onSaved(next, s?.status === "REJECTED" ? "수정해서 다시 제출했습니다. 운영자 확인을 기다립니다." : s ? "수정했습니다. 운영자 확인을 기다립니다." : "제출했습니다. 운영자 확인을 기다립니다.");
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  }

  const missingFields = err instanceof ApiErr && err.code === "CONTRACT_FIELDS_REQUIRED" ? ((err.details as { missing?: string[] })?.missing ?? []) : [];
  return (
    <section className="asec" aria-labelledby="s-cf">
      <h2 id="s-cf">{s ? (s.status === "REJECTED" ? "계약 내용 수정 · 다시 제출" : "계약 내용 수정") : "계약 내용 입력"}</h2>
      <fieldset style={{ border: 0, padding: 0, margin: "0 0 10px" }}>
        <legend className="fine">거래 종류 *</legend>
        <div className="seg" style={{ gridTemplateColumns: "repeat(4,minmax(0,1fr))" }}>
          {(Object.keys(KIND_KO) as Kind[]).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              onClick={() => {
                setKind(k);
                if ((k === "sale") !== (kind === "sale")) setCollected("BOTH");
              }}
            >
              {KIND_KO[k]}
            </button>
          ))}
        </div>
      </fieldset>
      <div className="grid2">
        <label htmlFor="c-date">계약일 *<input id="c-date" type="date" value={contractDate} onChange={(e) => setContractDate(e.target.value)} /></label>
        {lease ? (
          <>
            <MoneyInput id="c-deposit" label="보증금 (원)" value={deposit} onChange={setDeposit} required />
            {kind === "monthly" && <MoneyInput id="c-rent" label="월세 (원)" value={monthlyRent} onChange={setMonthlyRent} required />}
            {kind === "annual" && <MoneyInput id="c-arent" label="연세 (원/년)" value={annualRent} onChange={setAnnualRent} required />}
            <label htmlFor="c-ls">임대 시작일 *<input id="c-ls" type="date" value={leaseStart} onChange={(e) => setLeaseStart(e.target.value)} /></label>
            <label htmlFor="c-le">임대 종료일 *<input id="c-le" type="date" value={leaseEnd} onChange={(e) => setLeaseEnd(e.target.value)} /></label>
          </>
        ) : (
          <MoneyInput id="c-sale" label="매매가 (원)" value={salePrice} onChange={setSalePrice} required />
        )}
        <label htmlFor="c-paid">
          잔금(대금 집행) 완료 일시 (선택 · 참고)
          <input id="c-paid" type="datetime-local" value={paid} onChange={(e) => setPaid(e.target.value)} />
          <span className="fine">잔금 지급이 끝났을 때 입력합니다. 나중에 운영자가 기록할 수도 있습니다.</span>
        </label>
      </div>
      <h3>중개보수 (참고용 계산)</h3>
      <p className="fine" style={{ marginTop: 0 }}>중개보수는 고객과 직접 정산합니다. 아래 계산은 광고료를 정할 때 참고하는 금액이며, 플랫폼이 배분하지 않습니다.</p>
      {view.officetel && (
        <fieldset className="rs-row" style={{ marginBottom: 10 }}>
          <legend>오피스텔 주거용 요건 *</legend>
          <p className="fine" style={{ margin: 0 }}>
            전용 {view.officetel.maxAreaM2 ?? 85}㎡ 이하 + 입식부엌·화장실·목욕시설을 갖추면 주거용 요율을 적용합니다.
            {view.officetel.areaM2 && ` 매물 전용면적 ${view.officetel.areaM2}㎡`}
            {view.officetel.suggested !== null && ` → ${view.officetel.suggested ? "면적 기준 충족 가능" : "면적 기준 미충족"}`}
          </p>
          <p className="fine" style={{ margin: "2px 0 0" }}>시설 요건은 현장에서 확인한 뒤 아래에서 직접 고르세요.</p>
          <label className="chkrow"><input type="radio" name="c-otq" checked={officetelQ === true} onChange={() => setOfficetelQ(true)} /> 충족 (주거용 오피스텔 요율)</label>
          <label className="chkrow"><input type="radio" name="c-otq" checked={officetelQ === false} onChange={() => setOfficetelQ(false)} /> 미충족 (그 외 요율)</label>
        </fieldset>
      )}
      <div className="grid2">
        <label htmlFor="c-coll">
          중개보수를 받는 쪽 *
          <select id="c-coll" value={collected} onChange={(e) => setCollected(e.target.value as Collected)}>
            <option value="BOTH">{lease ? "양쪽 모두 (임차인·임대인)" : "양쪽 모두 (매수인·매도인)"}</option>
            {PAYER_SIDES[deal].map((sd) => <option key={sd} value={sd}>{COLLECTED_KO[sd]}</option>)}
          </select>
        </label>
        {paySides.filter((sd) => negSides[sd] !== undefined).map((sd) => (
          <label key={sd} htmlFor={`c-agr-${sd}`}>
            {SIDE_KO[sd]} 합의 요율 (%) (선택)
            <input id={`c-agr-${sd}`} inputMode="decimal" value={agreed[sd] ?? ""} onChange={(e) => setAgreed({ ...agreed, [sd]: e.target.value })} placeholder={negSides[sd] !== 10000 ? `상한 ${pctBp(negSides[sd])} 이내` : "예: 0.5"} aria-invalid={!!agreed[sd] && parsePct(agreed[sd]!) === null ? true : undefined} />
            <span className="fine">협의 구간: 상한요율{negSides[sd] !== 10000 ? ` ${pctBp(negSides[sd])}` : ""} 이내에서 합의한 요율. 비우면 상한 기준으로 참고 계산합니다.</span>
          </label>
        ))}
      </div>
      <label className="chkrow"><input type="checkbox" checked={vatIncl} onChange={(e) => setVatIncl(e.target.checked)} /> 중개보수 부가세를 별도로 받음 (표시만 · 배분하지 않음)</label>
      {!s && view.officeVatType && (
        <p className="fine" style={{ margin: "0 0 6px" }}>
          사무소 과세 유형이 {view.officeVatType === "SIMPLIFIED" ? "간이과세자라서 처음에는 '받지 않음'" : "일반과세자라서 처음에는 '받음'"}으로 채워 두었습니다. 실제와 다르면 바꾸세요.
        </p>
      )}
      <div className="rs-sub" style={{ marginTop: 6 }}>
        {!amountsReady ? (
          <p className="fine" style={{ margin: 0 }}>계약일·금액·임대 기간{view.officetel ? "·오피스텔 요건" : ""}을 입력하면 중개보수를 미리 계산합니다.</p>
        ) : preview ? (
          <FeePreviewBox p={preview} />
        ) : previewErr ? (
          <div className={previewErr.code === "AGREED_RATE_REQUIRED" ? "rs-note warn" : "missing"} role="alert">
            {previewErr.code === "AGREED_RATE_REQUIRED"
              ? `협의 구간입니다. 위 합의 요율 칸(${paySides.filter((sd) => negSides[sd] !== undefined && parsePct(agreed[sd] ?? "") === null).map((sd) => SIDE_KO[sd]).join(", ") || "합의 요율"})을 입력하면 중개보수를 계산합니다.`
              : previewErr.message}
          </div>
        ) : (
          <p className="fine" role="status" style={{ margin: 0 }}>계산 중…</p>
        )}
        {previewing && preview && <p className="fine" role="status" style={{ margin: "6px 0 0" }}>다시 계산 중…</p>}
      </div>

      <h3>광고료 *</h3>
      <p className="fine" style={{ marginTop: 0 }}>
        이 앱이 계산한 중개보수(참고) — 고객과 정한 중개보수를 참고해, 플랫폼에 낼 광고료를 입력하세요. 광고료는 부가세 별도입니다.
      </p>
      <div className="grid2">
        <MoneyInput id="c-adfee" label="광고료 (부가세 별도, 원)" value={adFee} onChange={setAdFee} required />
        <div className="rs-sub" aria-live="polite" style={{ margin: 0 }}>
          {adFeeNum > 0 ? (
            <dl className="rs-kv" style={{ margin: 0, whiteSpace: "nowrap" }}>
              <dt>광고료</dt><dd className="money">{won(adFeeNum)}</dd>
              <dt>부가세{view.adFeeConfig ? ` (${pctBp(view.adFeeConfig.vatBp)})` : ""}</dt><dd className="money">{won(adVat)}</dd>
              <dt>보낼 합계</dt><dd className="money"><b>{won(adFeeNum + adVat)}</b></dd>
            </dl>
          ) : (
            <p className="fine" style={{ margin: 0 }}>광고료를 입력하면 부가세와 합계를 보여 줍니다.</p>
          )}
        </div>
      </div>
      <p className="fine">운영자가 계약을 확인한 뒤 합계(광고료 + 부가세)를 플랫폼 계좌로 보내 주세요(계좌 정보는 운영자에게 위챗·전화로 확인, 송금할 때 통장 표시에 물건 번호 R-… 적기). 부가세는 확인 시점 세율로 확정됩니다.</p>

      <label htmlFor="c-note" style={{ marginTop: 10 }}>메모 (선택)<textarea id="c-note" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></label>

      <h3>계약서 사본 *</h3>
      <p className="fine" style={{ marginTop: 0 }}>PDF·JPG·PNG. 운영자 확인에 꼭 필요합니다. 개인정보가 담긴 서류라 열람 기록이 남습니다.</p>
      {doc && (
        <p className="acts-row" style={{ margin: "0 0 6px" }}>
          <a className="mini" href={doc.downloadUrl} download aria-label={`계약서 사본 ${doc.originalName} 내려받기`}>{doc.originalName} ({formatBytes(doc.sizeBytes)})</a>
          <span className="fine">올림 {fmtTime(doc.createdAt)}</span>
        </p>
      )}
      <label className="upl" htmlFor="c-doc">
        {doc ? "다른 파일로 바꾸기" : "＋ 계약서 사본 올리기"}
        <input id="c-doc" type="file" accept="application/pdf,image/jpeg,image/png" disabled={!!up} onChange={(e) => { pickDoc(e.target.files?.[0]); e.target.value = ""; }} />
      </label>
      {up && (
        <div style={{ marginTop: 6 }}>
          <span className="fine">{up.name} 올리는 중 {up.pct}%</span>
          <progress max={100} value={up.pct} style={{ width: "100%" }} aria-label="계약서 사본 업로드 진행률" />
        </div>
      )}
      {upErr && <div className="missing" role="alert">{upErr}</div>}

      <div className="acts-row" style={{ marginTop: 14 }}>
        <button className="mini pri" onClick={submit} disabled={busy || !!up} style={{ minWidth: 140 }}>
          {busy ? "저장 중…" : !s ? "제출" : s.status === "REJECTED" ? "다시 제출" : "수정 저장"}
        </button>
        {!doc && <span className="fine">계약서 사본 없이도 제출할 수 있지만, 운영자는 사본이 있어야 확인합니다.</span>}
      </div>
      {missingFields.length > 0 ? (
        <div className="missing" role="alert">필수 계약 항목이 비어 있습니다: {missingFields.map((m) => FIELD_KO[m] ?? m).join(", ")}</div>
      ) : (
        <ErrorBox error={err} />
      )}
    </section>
  );
}

/**
 * `locked`: a legacy share of this contract is already in a monthly payout → the payment date can no longer change.
 * `adLocked`: an ad-fee share is in a payout → the ad fee receipt can no longer be undone. `adDue`: ad fee + VAT.
 */
function AdminActions({ inquiryId, s, locked, adLocked, adDue, onSaved, reload }: {
  inquiryId: string; s: Submission; locked: boolean; adLocked: boolean; adDue: number | null; onSaved: (s: Submission, msg: string, w?: string[]) => void; reload: () => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [paid, setPaid] = useState(toLocalInput(s.paymentCompletedAt));
  const [payReason, setPayReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const base = `/api/inquiries/${encodeURIComponent(inquiryId)}/contract-submission`;

  async function run(fn: () => Promise<void>) {
    setErr(null);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  }
  const confirm = () =>
    run(async () => {
      const r = await api<{ submission: Submission; contract: { id: string; feeRuleVersion: number }; warnings: string[] }>(`${base}/confirm`, { method: "POST", json: note.trim() ? { note: note.trim() } : {} });
      onSaved(r.submission, `계약을 확인했습니다. 지금 적용 중인 광고료 배분과 요율표(버전 ${r.contract.feeRuleVersion})가 이 계약에 고정 저장되었습니다. 광고료 입금을 확인하면 아래에서 기록하세요.`, r.warnings);
    });
  const reject = () => {
    if (!reason.trim()) {
      setErr(new Error("반려 사유를 입력하세요."));
      return;
    }
    return run(async () => {
      const r = await api<Submission>(`${base}/reject`, { method: "POST", json: { reason: reason.trim() } });
      onSaved(r, "반려했습니다. 중개사가 수정해서 다시 제출할 수 있습니다.");
    });
  };
  const setPayment = () => {
    if (!payReason.trim()) {
      setErr(new Error("기록 사유를 입력하세요."));
      return;
    }
    return run(async () => {
      const r = await api<Submission>(base, { method: "PATCH", json: { paymentCompletedAt: fromLocalInput(paid), reason: payReason.trim() } });
      onSaved(r, r.paymentCompletedAt ? "대금 집행 완료일을 기록했습니다." : "대금 집행 완료일을 지웠습니다.");
    });
  };

  return (
    <section className="asec" aria-labelledby="s-adm">
      <h2 id="s-adm">운영자 확인 <span className="lock">플랫폼 운영자</span></h2>
      {s.status === "SUBMITTED" && (
        <>
          {!s.document && <div className="missing">계약서 사본이 없어 확인할 수 없습니다. 반려해서 사본을 요청하세요.</div>}
          <label htmlFor="a-note">확인 메모 (선택)<input id="a-note" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <div className="acts-row" style={{ marginTop: 8 }}>
            <button className="mini pri" disabled={busy || !s.document} onClick={confirm}>계약 확인</button>
          </div>
          <p className="fine">확인하면 지금 적용 중인 광고료 배분(QR 매장·통역원·플랫폼)과 부가세율이 이 계약에 저장되고, 나중에 설정을 바꿔도 이 계약에는 영향이 없습니다. 광고료가 틀렸으면 반려하세요.</p>
          <label htmlFor="a-reason" style={{ marginTop: 10 }}>반려 사유<input id="a-reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="예: 계약서 사본의 보증금과 입력값이 다릅니다" /></label>
          <div className="acts-row" style={{ marginTop: 8 }}>
            <button className="mini" disabled={busy} onClick={reject}>반려</button>
          </div>
        </>
      )}
      {s.status === "REJECTED" && <p className="fine">반려된 계약입니다. 중개사가 수정해서 다시 제출하면 확인할 수 있습니다.</p>}
      {s.status === "CONFIRMED" && s.adFeeAmount !== null && (
        <AdFeeReceiptBox inquiryId={inquiryId} s={s} adLocked={adLocked} adDue={adDue} reload={reload} />
      )}
      {s.status === "CONFIRMED" && (
        <>
          <p style={{ margin: "0 0 8px" }}>
            확인 완료 {s.reviewedAt ? fmtTime(s.reviewedAt) : ""} ·{" "}
            {s.adFeeAmount !== null ? (
              <span>잔금(대금 집행) 날짜는 참고 기록입니다. 정산은 광고료 입금 기준입니다.</span>
            ) : s.payable ? <b>정산 지급 대상</b> : <span>대금 집행 완료일이 기록되면 정산 지급 대상이 됩니다.</span>}
          </p>
          <div className="grid2">
            <label htmlFor="a-paid">
              대금 집행 완료 일시 (한국 시간)
              <input id="a-paid" type="datetime-local" value={paid} max={kstLocalInput()} disabled={locked} aria-describedby={locked ? "a-paid-lock" : undefined} onChange={(e) => setPaid(e.target.value)} />
            </label>
            {!locked && <label htmlFor="a-preason">기록 사유 *<input id="a-preason" maxLength={300} value={payReason} onChange={(e) => setPayReason(e.target.value)} placeholder="예: 잔금 입금 확인(통장 사본)" /></label>}
          </div>
          {locked ? (
            <p id="a-paid-lock" className="rs-note">이 계약의 배분 몫이 이미 월 결산(지급)에 포함되어 대금 집행일을 바꿀 수 없습니다.</p>
          ) : (
            <div className="acts-row" style={{ marginTop: 8 }}>
              <button className="mini pri" disabled={busy} onClick={setPayment}>대금 집행 완료일 저장</button>
            </div>
          )}
        </>
      )}
      <ErrorBox error={err} />
    </section>
  );
}

/** 광고료 입금 확인 (ADMIN): record date / amount (= ad fee + VAT) / method / reference; undo while not in a payout. */
function AdFeeReceiptBox({ inquiryId, s, adLocked, adDue, reload }: { inquiryId: string; s: Submission; adLocked: boolean; adDue: number | null; reload: () => Promise<void> }) {
  const [on, setOn] = useState(kstToday());
  const [amount, setAmount] = useState(adDue !== null ? String(adDue) : "");
  const [method, setMethod] = useState("TRANSFER");
  const [ref, setRef] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const url = `/api/inquiries/${encodeURIComponent(inquiryId)}/contract-submission/ad-fee-receipt`;
  async function run(fn: () => Promise<string>) {
    setErr(null);
    setBusy(true);
    try {
      setMsg(await fn());
      await reload();
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
  }
  const r = s.adFeeReceipt;
  return (
    <div className="rs-sub" style={{ marginBottom: 10 }}>
      <h3 style={{ marginTop: 0 }}>광고료 입금 확인</h3>
      {msg && <p className="msg-ok" role="status">{msg}</p>}
      {r ? (
        <>
          <p style={{ margin: "0 0 6px" }}>
            <b>입금 확인 {r.receivedOn}</b> · {won(r.amount)} · {AD_METHOD_KO[r.method] ?? r.method}{r.reference ? ` · ${r.reference}` : ""} · 정산 월 {r.settleMonth}
          </p>
          {adLocked ? (
            <p className="rs-note">이 광고료의 배분 몫이 이미 월 결산(지급)에 포함되어 입금 기록을 취소할 수 없습니다.</p>
          ) : (
            <div className="acts-row">
              <label style={{ flex: 1, minWidth: 220 }}>취소 사유<input value={why} maxLength={300} onChange={(e) => setWhy(e.target.value)} placeholder="예: 다른 계약의 입금을 잘못 기록함" /></label>
              <button
                className="mini"
                disabled={busy}
                onClick={() => {
                  if (!why.trim()) return setErr(new Error("취소 사유를 입력하세요."));
                  return run(async () => {
                    await api(`${url}/undo`, { method: "POST", json: { reason: why.trim() } });
                    return "입금 기록을 취소했습니다.";
                  });
                }}
              >
                입금 기록 취소
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="fine" style={{ marginTop: 0 }}>중개사가 보낸 합계 {adDue !== null ? won(adDue) : ""}(광고료 + 부가세)가 들어오면 기록하세요. 기록한 날짜가 속한 달에 QR 매장·통역원 몫을 정산합니다.</p>
          <div className="grid2">
            <label htmlFor="ad-on">입금일 (한국 날짜) *<input id="ad-on" type="date" value={on} max={kstToday()} onChange={(e) => setOn(e.target.value)} /></label>
            <MoneyInput id="ad-amt" label="입금액 (원)" value={amount} onChange={setAmount} required />
            <label htmlFor="ad-m">입금 방법 *
              <select id="ad-m" value={method} onChange={(e) => setMethod(e.target.value)}>
                {Object.entries(AD_METHOD_KO).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
              </select>
            </label>
            <label htmlFor="ad-ref">참고 (선택)<input id="ad-ref" maxLength={200} value={ref} onChange={(e) => setRef(e.target.value)} placeholder="예: 입금자명, 통장 거래 메모" /></label>
          </div>
          <div className="acts-row" style={{ marginTop: 8 }}>
            <button
              className="mini pri"
              disabled={busy}
              onClick={() => {
                if (!on || !amount) return setErr(new Error("입금일과 입금액을 입력하세요."));
                return run(async () => {
                  const x = await api<{ warnings: string[] }>(url, { method: "POST", json: { receivedOn: on, amount, method, ...(ref.trim() ? { reference: ref.trim() } : {}) } });
                  const closed = x.warnings.find((w) => w.startsWith("MONTH_ALREADY_CLOSED:"));
                  return `광고료 입금을 기록했습니다.${closed ? ` ${closed.split(":")[1]}은 이미 결산한 달이라 '다시 결산'을 해야 지급 건에 들어갑니다.` : ""}`;
                });
              }}
            >
              광고료 입금 확인 기록
            </button>
          </div>
        </>
      )}
      <ErrorBox error={err} />
    </div>
  );
}
