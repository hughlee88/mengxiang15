"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { formatWon } from "@/lib/money";
import { api, ApiErr } from "./api";
import { ErrorBox } from "./ErrorBox";
import { fmtTime } from "./RawAssets";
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
  salePrice: number | null;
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
interface ContractInfo { id: string; feeRuleVersion: number; createdAt: string; supersedesId: string | null; confirmNote: string | null }
interface View { inquiryId: string; listingId: string; listingNo: string; submission: Submission | null; contract?: ContractInfo | null }

const STATUS_KO: Record<Submission["status"], string> = { SUBMITTED: "운영자 확인 대기", CONFIRMED: "운영자 확인 완료", REJECTED: "반려됨 · 수정 후 다시 제출" };
const STATUS_BD: Record<Submission["status"], string> = { SUBMITTED: "pending", CONFIRMED: "approved", REJECTED: "miss" };
const WARN_KO: Record<string, string> = {
  SALE_RULES_MISSING: "매매 배분 규칙이 아직 설정되지 않았습니다. 정산(W4) 전에 '설정'에서 매매 배분 규칙을 입력해야 지급액이 계산됩니다.",
  LEGACY_OVERRIDE_NOT_CARRIED: "이전 계약에 있던 건별 예외 배분은 새 계약으로 옮겨지지 않았습니다. 필요하면 정산 화면에서 다시 입력하세요.",
};
/** "PAYEE_UNRESOLVED:pt_code" → Korean (party type code is shown as-is) */
function warnKo(w: string) {
  if (WARN_KO[w]) return WARN_KO[w];
  const m = /^PAYEE_UNRESOLVED:(.+)$/.exec(w);
  if (m) return `지급받을 계정을 자동으로 정하지 못한 당사자가 있습니다 (${m[1]}). 정산(W4) 때 운영자가 지정해야 합니다.`;
  return w;
}
const FIELD_KO: Record<string, string> = {
  deposit: "보증금", monthlyRent: "월세", salePrice: "매매가", leaseStart: "임대 시작일", leaseEnd: "임대 종료일", contractDate: "계약일",
};

/** 3 choices on screen → backend dealKind LEASE (월세·전세: 전세 = 월세 없음) / SALE */
type Kind = "monthly" | "jeonse" | "sale";
const KIND_KO: Record<Kind, string> = { monthly: "월세", jeonse: "전세", sale: "매매" };

const digits = (s: string) => s.replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 15);
const withCommas = (d: string) => d.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const moneyStr = (v: number | null) => (v === null ? "" : String(v));

/** ISO → value for <input type="datetime-local"> (local time) */
function toLocalInput(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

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
          <span className="bd" title="확인 시점에 저장된 배분 규칙 스냅샷">배분 규칙 버전 {v.contract.feeRuleVersion} 적용 · 확인 {new Date(v.contract.createdAt).toLocaleString("ko-KR")}</span>
        )}
        {v?.contract?.confirmNote && <p className="fine">확인 메모: {v.contract.confirmNote}</p>}
      </p>
      {okMsg && <p className="msg-ok" role="status">{okMsg}</p>}
      {warnings.length > 0 && (
        <div className="missing" role="alert">
          <b>확인 시 경고</b>
          <ul>{warnings.map((w) => <li key={w}>{warnKo(w)}</li>)}</ul>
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

      {isAdmin && s && <AdminActions key={s.updatedAt} inquiryId={v.inquiryId} s={s} onSaved={onSaved} />}
      {isBroker && s?.status === "CONFIRMED" && <p className="fine">운영자가 확인한 계약은 수정할 수 없습니다. 바꿀 내용이 있으면 운영자에게 문의하세요.</p>}
    </div>
  );
}

function SubmissionView({ s }: { s: Submission }) {
  const kind: Kind = s.dealKind === "SALE" ? "sale" : s.monthlyRent ? "monthly" : "jeonse";
  const rows: [string, string][] = [
    ["거래 종류", KIND_KO[kind]],
    ["계약일", s.contractDate],
    ...(s.dealKind === "LEASE"
      ? ([
          ["보증금", formatWon(s.deposit)],
          ...(kind === "monthly" ? ([["월세", formatWon(s.monthlyRent)]] as [string, string][]) : []),
          ["임대 기간", `${s.leaseStart ?? "-"} ~ ${s.leaseEnd ?? "-"}`],
        ] as [string, string][])
      : ([["매매가", formatWon(s.salePrice)]] as [string, string][])),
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
  const [kind, setKind] = useState<Kind>(s ? (s.dealKind === "SALE" ? "sale" : s.monthlyRent ? "monthly" : "jeonse") : "monthly");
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
    const body = {
      dealKind: lease ? "LEASE" : "SALE",
      contractDate,
      deposit: lease ? deposit : null,
      monthlyRent: kind === "monthly" ? monthlyRent : null,
      salePrice: lease ? null : salePrice,
      leaseStart: lease ? leaseStart : null,
      leaseEnd: lease ? leaseEnd : null,
      paymentCompletedAt: fromLocalInput(paid),
      documentRawAssetId: doc?.id ?? null,
      note,
    };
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
        <div className="seg" style={{ gridTemplateColumns: "repeat(3,minmax(0,1fr))" }}>
          {(Object.keys(KIND_KO) as Kind[]).map((k) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>{KIND_KO[k]}</button>
          ))}
        </div>
      </fieldset>
      <div className="grid2">
        <label htmlFor="c-date">계약일 *<input id="c-date" type="date" value={contractDate} onChange={(e) => setContractDate(e.target.value)} /></label>
        {lease ? (
          <>
            <MoneyInput id="c-deposit" label="보증금 (원)" value={deposit} onChange={setDeposit} required />
            {kind === "monthly" && <MoneyInput id="c-rent" label="월세 (원)" value={monthlyRent} onChange={setMonthlyRent} required />}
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

function AdminActions({ inquiryId, s, onSaved }: { inquiryId: string; s: Submission; onSaved: (s: Submission, msg: string, w?: string[]) => void }) {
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
      onSaved(r.submission, `계약을 확인했습니다. 배분 규칙 버전 ${r.contract.feeRuleVersion}이 계약(${r.contract.id})에 스냅샷으로 저장되었습니다.`, r.warnings);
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
            <label htmlFor="a-paid">대금 집행 완료 일시<input id="a-paid" type="datetime-local" value={paid} onChange={(e) => setPaid(e.target.value)} /></label>
            <label htmlFor="a-preason">기록 사유 *<input id="a-preason" maxLength={300} value={payReason} onChange={(e) => setPayReason(e.target.value)} placeholder="예: 잔금 입금 확인(통장 사본)" /></label>
          </div>
          <div className="acts-row" style={{ marginTop: 8 }}>
            <button className="mini pri" disabled={busy} onClick={setPayment}>대금 집행 완료일 저장</button>
          </div>
        </>
      )}
      <ErrorBox error={err} />
    </section>
  );
}
