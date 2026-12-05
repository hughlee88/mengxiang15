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
import { FeeCard, SIDE_KO, CLASS_KO, COLLECTED_KO, parsePct, pctBp, bpToInput, persistedFeeView, won, type FeeView, type PersistedFee } from "./SettlementCommon";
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
type Side = "TENANT" | "LANDLORD" | "BUYER" | "SELLER";
type Collected = Side | "BOTH";
interface PreviewShare { partyTypeId: string; partyCode: string | null; partyName: string | null; ratioBp: number; amount: number; isRemainder: boolean; accountKind: string | null; accountId: string | null; accountName?: string | null; note: string | null }
interface PreviewSide {
  side: Side; status: string; maxRateBp: number | null; agreedRateBp: number | null; rateAppliedBp: number | null; negotiable: boolean;
  capAmount: number | null; capApplied: boolean; feeAmount: number; brokerVatAmount: number | null; lines: string[]; shares: PreviewShare[] | null;
}
interface Preview { feeRuleVersion: number; propertyClass: string; paySides: Side[]; transactionAmount: number; basis: Record<string, unknown>; sides: PreviewSide[] }
type PreviewOrError = Preview | { error: { code: string; message: string; details: unknown } };
interface OfficetelHint { suggested: boolean | null; areaM2: string | null; maxAreaM2: number | null }
interface ContractInfo { id: string; feeRuleVersion: number; createdAt: string; supersedesId: string | null; confirmNote: string | null }
interface View {
  inquiryId: string; listingId: string; listingNo: string; submission: Submission | null; contract?: ContractInfo | null;
  settlement?: PersistedFee[] | null; feePreview?: PreviewOrError | null; officetel?: OfficetelHint | null;
  /** office 과세 유형 → default of brokerVatIncluded for a new submission (일반과세자 true, 간이과세자 / 미입력 false) */
  officeVatType?: "GENERAL" | "SIMPLIFIED" | null; brokerVatDefault?: boolean;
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

/** 중개보수 미리보기 (rules in force now). ADMIN previews include the split rows. */
function FeePreviewBox({ p, title }: { p: Preview; title?: string }) {
  const total = p.sides.reduce((a, x) => a + x.feeAmount, 0);
  const vat = p.sides.reduce((a, x) => a + (x.brokerVatAmount ?? 0), 0);
  return (
    <div className="rs-preview" aria-live="polite">
      <h3 style={{ marginTop: 0 }}>{title ?? "중개보수 미리보기"} <span className="lock">지금 적용 중인 규칙 v{p.feeRuleVersion} 기준 · 확인 시점 규칙으로 확정</span></h3>
      <p className="badges" style={{ margin: "0 0 8px" }}>
        <span className="bd">{CLASS_KO[p.propertyClass] ?? p.propertyClass}</span>
        <span className="bd">거래금액 {won(p.transactionAmount)}</span>
        <span className="bd approved">중개보수 합계 {won(total)}</span>
        {vat > 0 && <span className="bd">부가세 별도 {won(vat)}</span>}
      </p>
      <div className="rs-grid">
        {p.sides.map((sd) => <FeeCard key={sd.side} f={previewView(sd)} sharesTitle={`${SIDE_KO[sd.side]} 배분 (예상)`} />)}
      </div>
    </div>
  );
}

const STATUS_KO: Record<Submission["status"], string> = { SUBMITTED: "운영자 확인 대기", CONFIRMED: "운영자 확인 완료", REJECTED: "반려됨 · 수정 후 다시 제출" };
const STATUS_BD: Record<Submission["status"], string> = { SUBMITTED: "pending", CONFIRMED: "approved", REJECTED: "miss" };
const FIELD_KO: Record<string, string> = {
  deposit: "보증금", monthlyRent: "월세", annualRent: "연세", salePrice: "매매가", leaseStart: "임대 시작일", leaseEnd: "임대 종료일", contractDate: "계약일",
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
        {s?.payable && <span className="bd approved">정산 지급 대상 (계약 확인 + 대금 집행 완료)</span>}
        {s?.contractId && <span className="bd">계약 {s.contractId}</span>}
        {v?.contract && (
          <span className="bd" title="확인 시점에 저장된 배분 규칙 스냅샷">배분 규칙 버전 {v.contract.feeRuleVersion} 적용 · 확인 {fmtDateTime(v.contract.createdAt)}</span>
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
          <h2 id="s-pv">중개보수 미리보기</h2>
          {"error" in v.feePreview ? <div className="missing" role="alert">{v.feePreview.error.message}</div> : <FeePreviewBox p={v.feePreview} title="제출된 내용 기준 계산" />}
        </section>
      )}
      {s?.status === "CONFIRMED" && v.settlement && <SettlementSection fees={v.settlement} broker={isBroker && !isAdmin} />}

      {isAdmin && s && <AdminActions key={s.updatedAt} inquiryId={v.inquiryId} s={s} locked={!!v.settlement?.some((f) => f.splits.some((x) => x.payout))} onSaved={onSaved} />}
      {isBroker && s?.status === "CONFIRMED" && <p className="fine">운영자가 확인한 계약은 수정할 수 없습니다. 바꿀 내용이 있으면 운영자에게 문의하세요.</p>}
    </div>
  );
}

/** confirmed contract: persisted fees + shares with status and payout (BROKER: own office's shares only) */
function SettlementSection({ fees, broker }: { fees: PersistedFee[]; broker: boolean }) {
  const total = fees.reduce((a, f) => a + f.feeAmount, 0);
  return (
    <section className="asec" aria-labelledby="s-st">
      <h2 id="s-st">중개보수 · 정산 <span className="lock">계약 확인 시점 규칙으로 확정</span></h2>
      <p className="badges" style={{ margin: "0 0 8px" }}>
        <span className="bd approved">중개보수 합계 {won(total)}</span>
        {fees.some((f) => f.status !== "OK") && <span className="bd miss">배분 미완료 항목 있음</span>}
      </p>
      {fees.length === 0 && <p className="fine">계산된 중개보수가 없습니다.</p>}
      <div className="rs-grid">
        {fees.map((f) => <FeeCard key={f.id} f={persistedFeeView(f)} sharesTitle={broker ? `${SIDE_KO[f.side] ?? f.side} · 우리 사무소 몫` : `${SIDE_KO[f.side] ?? f.side} 배분`} />)}
      </div>
      <p className="fine">상태: 예상(대금 집행 전) → 지급 대상(대금 집행 완료) → 지급 중(월 결산) → 지급 완료. 플랫폼 보유 몫은 지급하지 않습니다.</p>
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
    ["대금 집행 완료", s.paymentCompletedAt ? fmtTime(s.paymentCompletedAt) : "아직 기록 없음"],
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
    };
  })();

  const amountsReady = !!contractDate && (lease ? !!deposit && !!leaseStart && !!leaseEnd && (kind !== "monthly" || !!monthlyRent) && (kind !== "annual" || !!annualRent) : !!salePrice) && (!view.officetel || officetelQ !== null);
  const previewKey = amountsReady ? JSON.stringify({ ...body, note: "", documentRawAssetId: null, paymentCompletedAt: null }) : "";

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
    for (const side of paySides) if (negSides[side] !== undefined && parsePct(agreed[side] ?? "") === null) missing.push(`${SIDE_KO[side]} 합의 요율`);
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
          대금 집행 완료 일시 (선택)
          <input id="c-paid" type="datetime-local" value={paid} onChange={(e) => setPaid(e.target.value)} />
          <span className="fine">잔금 지급이 끝났을 때 입력합니다. 나중에 운영자가 기록할 수도 있습니다.</span>
        </label>
      </div>
      <h3>중개보수</h3>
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
            {SIDE_KO[sd]} 합의 요율 (%) *
            <input id={`c-agr-${sd}`} inputMode="decimal" value={agreed[sd] ?? ""} onChange={(e) => setAgreed({ ...agreed, [sd]: e.target.value })} placeholder={negSides[sd] !== 10000 ? `상한 ${pctBp(negSides[sd])} 이내` : "예: 0.5"} aria-invalid={!!agreed[sd] && parsePct(agreed[sd]!) === null ? true : undefined} />
            <span className="fine">협의 구간: 상한요율{negSides[sd] !== 10000 ? ` ${pctBp(negSides[sd])}` : ""} 이내에서 실제 합의한 요율</span>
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

/** `locked`: a share of this contract is already in a monthly payout → the payment date can no longer change */
function AdminActions({ inquiryId, s, locked, onSaved }: { inquiryId: string; s: Submission; locked: boolean; onSaved: (s: Submission, msg: string, w?: string[]) => void }) {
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
      onSaved(r.submission, `계약을 확인했습니다. 지금 적용 중인 배분 규칙(버전 ${r.contract.feeRuleVersion})이 이 계약에 고정 저장되었습니다.`, r.warnings);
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
          <p className="fine">확인하면 지금 적용 중인 배분 규칙이 이 계약에 스냅샷으로 저장되고, 이후 규칙을 바꿔도 이 계약에는 영향이 없습니다.</p>
          <label htmlFor="a-reason" style={{ marginTop: 10 }}>반려 사유<input id="a-reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="예: 계약서 사본의 보증금과 입력값이 다릅니다" /></label>
          <div className="acts-row" style={{ marginTop: 8 }}>
            <button className="mini" disabled={busy} onClick={reject}>반려</button>
          </div>
        </>
      )}
      {s.status === "REJECTED" && <p className="fine">반려된 계약입니다. 중개사가 수정해서 다시 제출하면 확인할 수 있습니다.</p>}
      {s.status === "CONFIRMED" && (
        <>
          <p style={{ margin: "0 0 8px" }}>
            확인 완료 {s.reviewedAt ? fmtTime(s.reviewedAt) : ""} ·{" "}
            {s.payable ? <b>정산 지급 대상</b> : <span>대금 집행 완료일이 기록되면 정산 지급 대상이 됩니다.</span>}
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
