"use client";

import { normalizeWarnings, warnText, warnsText } from "./warnings";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { AD_PAY_KO, AD_PAY_RULE, AdFeePaymentEditor, type AdFeePaymentView } from "./AdFeePayment";
import { PayoutMonth } from "./PayoutMonth";
import type { PartyType } from "./PartyTypesPanel";
import { periodFor, type Period } from "./StoreStats";
import { mergeRoundingRows, samePartyAndPayee } from "@/server/settlement/display";
import {
  ACCOUNT_KIND_KO, AD_METHOD_KO, DEAL_KO, FeeCard, RsTabs, SHARE_STATUS_KO, SIDE_KO, STATUS_ORDER, bpToInput, digitsOnly, fmtKst, parsePct, pctBp, persistedFeeView,
  kstThisMonth, withCommas, won, type PersistedFee, type ShareStatus,
} from "./SettlementCommon";

interface ContractItem {
  contractId: string; inquiryId: string; inquiryKind: string; listingId: string | null; listingNo: string | null;
  officeId: string | null; officeName: string | null; storeId: string | null; storeName: string | null;
  dealKind: "LEASE" | "SALE"; deposit: number | null; monthlyRent: number | null; annualRent: number | null; salePrice: number | null;
  contractDate: string | null; paymentCompletedAt: string | null; settleMonth: string | null; feeRuleVersion: number; feeCollectedFrom: string | null;
  model?: "AD_FEE" | "LEGACY";
  adFee?: { amount: number; vat: number; total: number; payment: AdFeePaymentView | null } | null;
  override: { reason: string | null; by: string | null; at: string | null; value: unknown } | null;
  fees: PersistedFee[];
  totals: { fee: number; brokerVat: number; adFee?: number };
  warnings: string[];
}
interface ContractDetail extends ContractItem {
  live: boolean;
  confirmed: boolean;
  overrideHistory: { id: string; before: unknown; after: unknown; reason: string; changedBy: string; at: string }[];
}


/** rule version whose split rows the operator applied to the contract ("현재 규칙 적용"); null when none */
function appliedVersion(c: Pick<ContractItem, "override">): number | null {
  const v = (c.override?.value as { appliedFeeRuleVersion?: unknown } | null | undefined)?.appliedFeeRuleVersion;
  return typeof v === "number" ? v : null;
}

/** display only: the rounding remainder row (끝수) is folded into its party's row — stored splits unchanged */
const mergedFee = (f: PersistedFee): PersistedFee => ({ ...f, splits: mergeRoundingRows(f.splits, samePartyAndPayee) });

interface PendingSubmission { submissionId: string; inquiryId: string; listingNo: string; officeId: string; officeName: string | null; dealKind: "LEASE" | "SALE"; contractDate: string; adFee: number | null; submittedAt: string }

/** /admin/settlement — ADMIN: 광고료 입금 · 계약 확인 대기 · 월별 광고료 합계 (세금계산서용) · 건별 · 기간별/업체별 · 월 결산 */
export function SettlementAdmin() {
  const [tab, setTab] = useState<"adfees" | "pending" | "invoice" | "contracts" | "summary" | "month">("adfees");
  const [pending, setPending] = useState<{ count: number; items: PendingSubmission[] } | null>(null);
  const [pendingErr, setPendingErr] = useState<unknown>(null);
  const loadPending = useCallback(async () => {
    try {
      setPending(await api<{ count: number; items: PendingSubmission[] }>("/api/admin/settlement/submissions"));
      setPendingErr(null);
    } catch (e) {
      setPendingErr(e);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch (count on the tab)
    loadPending();
  }, [loadPending]);
  return (
    <>
      <h1 style={{ fontSize: 20, margin: "0 0 10px" }}>부동산 정산</h1>
      <RsTabs
        label="정산 보기"
        value={tab}
        onChange={(t) => {
          setTab(t);
          if (t === "pending") loadPending();
        }}
        tabs={[["adfees", "광고료 입금"], ["pending", `계약 확인 대기${pending ? ` ${pending.count}` : ""}`], ["invoice", "월별 광고료 합계"], ["contracts", "건별"], ["summary", "기간별·업체별"], ["month", "월 결산·지급"]]}
      />
      {tab === "adfees" && <AdFeesTab />}
      {tab === "pending" && <PendingTab d={pending} err={pendingErr} />}
      {tab === "invoice" && <MonthlyInvoiceTab />}
      {tab === "contracts" && <ContractsTab />}
      {tab === "summary" && <SummaryTab />}
      {tab === "month" && <PayoutMonth />}
    </>
  );
}

// ───────────────────────────── 계약 확인 대기 ─────────────────────────────

function PendingTab({ d, err }: { d: { count: number; items: PendingSubmission[] } | null; err: unknown }) {
  return (
    <section className="asec" aria-labelledby="pd-h">
      <h2 id="pd-h">계약 확인 대기</h2>
      <p className="fine" style={{ marginTop: 0 }}>중개사가 제출했고 운영자 확인을 기다리는 계약입니다. 오래된 순서입니다. 계약 내용 화면에서 확인하거나 반려하세요. 확인해야 광고료 입금을 기록할 수 있습니다.</p>
      <ErrorBox error={err} />
      {!d && !err && <div className="fine" role="status">불러오는 중…</div>}
      {d && d.items.length === 0 && <p className="empty">확인을 기다리는 계약이 없습니다.</p>}
      {d && d.items.length > 0 && (
        <div className="tblwrap">
          <table className="tbl">
            <caption className="sr-only">계약 확인 대기 목록 {d.count}건</caption>
            <thead><tr><th scope="col">물건</th><th scope="col">중개사무소</th><th scope="col">거래</th><th scope="col">계약일</th><th scope="col">광고료 (부가세 별도)</th><th scope="col">제출</th><th scope="col"><span className="sr-only">열기</span></th></tr></thead>
            <tbody>
              {d.items.map((x) => (
                <tr key={x.submissionId}>
                  <td className="nw"><b translate="no">{x.listingNo}</b></td>
                  <td>{x.officeName ?? x.officeId}</td>
                  <td>{DEAL_KO[x.dealKind]}</td>
                  <td className="nw">{x.contractDate}</td>
                  <td className="money nw">{x.adFee === null ? "—" : won(x.adFee)}</td>
                  <td className="nw fine">{fmtKst(x.submittedAt)}</td>
                  <td><Link className="mini sm" href={`/admin/inquiries/${x.inquiryId}/contract`} aria-label={`${x.listingNo} 계약 내용 화면 열기`}>계약 내용 화면</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ───────────────────────────── 건별 ─────────────────────────────

function ContractsTab() {
  const [period, setPeriod] = useState<Period>(() => periodFor("this"));
  const [dateField, setDateField] = useState<"basis" | "contract" | "payment" | "receipt">("basis");
  const [officeId, setOfficeId] = useState("");
  const [storeId, setStoreId] = useState("");
  const [offices, setOffices] = useState<{ id: string; name: string }[]>([]);
  const [stores, setStores] = useState<{ id: string; code: string; name: string }[]>([]);
  const [items, setItems] = useState<ContractItem[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [open, setOpen] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    api<{ items: { id: string; name: string }[] }>("/api/offices").then((d) => setOffices(d.items), () => {});
    api<{ items: { id: string; code: string; name: string }[] }>("/api/admin/stores?take=100").then((d) => setStores(d.items), () => {});
  }, []);

  const load = useCallback(async () => {
    const my = ++seq.current; // ignore responses of superseded filters
    const q = new URLSearchParams({ from: period.from, to: period.to, dateField });
    if (officeId) q.set("officeId", officeId);
    if (storeId) q.set("storeId", storeId);
    try {
      const r = await api<{ items: ContractItem[] }>(`/api/admin/settlement/contracts?${q}`);
      if (my !== seq.current) return;
      setItems(r.items);
      setErr(null);
    } catch (e) {
      if (my === seq.current) setErr(e);
    }
  }, [period, dateField, officeId, storeId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on filter change
    load();
  }, [load]);

  return (
    <section className="asec" aria-labelledby="c-h">
      <h2 id="c-h">계약 건별 정산</h2>
      <PeriodFields value={period} onChange={setPeriod} />
      <div className="filters">
        <label>기준일
          <select value={dateField} onChange={(e) => setDateField(e.target.value as typeof dateField)}>
            <option value="basis">정산 기준일 (광고료 전액 입금일, 그 전이면 계약일)</option>
            <option value="receipt">광고료 전액 입금일</option>
            <option value="payment">대금 집행 완료일 (참고)</option>
            <option value="contract">계약일</option>
          </select>
        </label>
        <label>중개사무소
          <select value={officeId} onChange={(e) => setOfficeId(e.target.value)}>
            <option value="">전체</option>
            {offices.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </label>
        <label>QR 매장
          <select value={storeId} onChange={(e) => setStoreId(e.target.value)}>
            <option value="">전체</option>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
          </select>
        </label>
      </div>
      <ErrorBox error={err} />
      {!items && !err && <div className="fine" role="status">불러오는 중…</div>}
      {items && items.length === 0 && <p className="empty">이 기간에 확인된 계약이 없습니다.</p>}
      {items && items.length > 0 && (
        <div className="tblwrap">
          <table className="tbl">
            <caption className="sr-only">계약 건별 정산 목록 ({period.from} ~ {period.to}, KST)</caption>
            <thead>
              <tr>
                <th scope="col">물건</th><th scope="col">거래</th><th scope="col">사무소 · 매장</th><th scope="col">계약일 · 정산 기준</th>
                <th scope="col">광고료 · 참고 중개보수</th><th scope="col">상태</th><th scope="col"><span className="sr-only">상세</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((c) => (
                <Fragment key={c.contractId}>
                  <tr className={c.warnings.length ? "od" : undefined}>
                    <td className="nw"><b translate="no">{c.listingNo ?? "—"}</b><div className="fine">규칙 v{c.feeRuleVersion}{appliedVersion(c) !== null ? ` → v${appliedVersion(c)} 적용` : ""}</div></td>
                    <td>{DEAL_KO[c.dealKind]}<div className="fine money">{amountLine(c)}</div></td>
                    <td>{c.officeName ?? "—"}<div className="fine">{c.storeName ?? "귀속 매장 없음"}</div></td>
                    <td className="nw">
                      {c.contractDate ?? "—"}
                      <div className="fine">
                        {c.adFee
                          ? c.adFee.payment?.paidInFullOn ? `광고료 전액 입금 ${c.adFee.payment.paidInFullOn}`
                            : c.adFee.payment && c.adFee.payment.paid > 0 ? `${AD_PAY_KO.PARTIAL} · 남은 금액 ${won(c.adFee.payment.remaining)}` : "광고료 입금 전"
                          : c.paymentCompletedAt ? `집행 ${fmtKst(c.paymentCompletedAt)}` : "대금 집행 전 (이전 방식)"}
                      </div>
                    </td>
                    <td className="money nw">
                      {c.adFee ? (
                        <>광고료 {won(c.adFee.amount)}<div className="fine">부가세 {won(c.adFee.vat)} · 참고 중개보수 {won(c.totals.fee)}</div></>
                      ) : (
                        <>{won(c.totals.fee)}{c.totals.brokerVat ? <div className="fine">부가세 {won(c.totals.brokerVat)}</div> : null}</>
                      )}
                    </td>
                    <td className="nw">
                      {c.settleMonth && <span className="bd">정산 {c.settleMonth}</span>}
                      {c.override && <span className="bd pending">예외</span>}
                      {normalizeWarnings(c.warnings).map((w) => <span key={w} className="bd miss" title={warnText(w)}>{warnText(w, { short: true })}</span>)}
                    </td>
                    <td>
                      <button className="mini sm" aria-expanded={open === c.contractId} onClick={() => setOpen(open === c.contractId ? null : c.contractId)} aria-label={`${c.listingNo ?? c.contractId} 상세 ${open === c.contractId ? "닫기" : "열기"}`}>
                        {open === c.contractId ? "닫기" : "상세"}
                      </button>
                    </td>
                  </tr>
                  {open === c.contractId && (
                    <tr>
                      <td colSpan={7} className="rs-detail">
                        <ContractDetailView id={c.contractId} onChanged={load} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function amountLine(c: ContractItem) {
  if (c.dealKind === "SALE") return `매매가 ${won(c.salePrice)}`;
  const rent = c.annualRent !== null ? `연세 ${won(c.annualRent)}` : c.monthlyRent ? `월세 ${won(c.monthlyRent)}` : "전세";
  return `보증금 ${won(c.deposit)} · ${rent}`;
}

/** 기간 (KST, 날짜 포함) — 이번 달 / 지난달 / 직접 지정 */
function PeriodFields({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  const [from, setFrom] = useState(value.from);
  const [to, setTo] = useState(value.to);
  return (
    <form
      className="filters"
      onSubmit={(e) => {
        e.preventDefault();
        if (from && to && from <= to) onChange({ from, to });
      }}
    >
      <div className="chips2" style={{ margin: 0 }}>
        {(["this", "last"] as const).map((m) => (
          <button key={m} type="button" className="pill" aria-pressed={periodFor(m).from === value.from && periodFor(m).to === value.to} onClick={() => { const p = periodFor(m); setFrom(p.from); setTo(p.to); onChange(p); }}>
            {m === "this" ? "이번 달" : "지난달"}
          </button>
        ))}
      </div>
      <label>시작일 (KST)<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label>종료일 (KST)<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      <button className="mini" type="submit" disabled={!from || !to || from > to}>조회</button>
    </form>
  );
}

function ContractDetailView({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [d, setD] = useState<ContractDetail | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [applyReason, setApplyReason] = useState("");
  const [busy, setBusy] = useState(false);
  const url = `/api/admin/settlement/contracts/${encodeURIComponent(id)}`;
  const load = useCallback(async () => {
    try {
      setD(await api<ContractDetail>(url));
    } catch (e) {
      setErr(e);
    }
  }, [url]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
  }, [load]);

  const after = (r: { contract: ContractDetail; warnings: string[] }, text: string) => {
    setD(r.contract);
    setMsg(`${text}${r.warnings.length ? ` ${warnsText(r.warnings)}` : ""}`);
    onChanged();
  };

  async function applyCurrent() {
    setErr(null);
    setMsg(null);
    if (!applyReason.trim()) return setErr(new Error("사유를 입력하세요."));
    setBusy(true);
    try {
      const r = await api<{ contract: ContractDetail; warnings: string[] }>(`${url}/apply-current-rules`, { method: "POST", json: { reason: applyReason.trim() } });
      const v = appliedVersion(r.contract);
      after(r, `현재 규칙${v !== null ? `(v${v})` : ""}의 배분을 이 계약에 적용했습니다.`);
      setApplyReason("");
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
  }

  if (!d) return err ? <ErrorBox error={err} /> : <div className="fine" role="status">불러오는 중…</div>;
  const rulesMissing = d.fees.some((f) => f.status === "RULES_MISSING" && !f.reference);
  const locked = d.fees.some((f) => f.splits.some((s) => s.payout));
  return (
    <div className="rs-sub" style={{ margin: 0 }}>
      <p className="badges" style={{ margin: "0 0 8px" }}>
        <span className="bd">계약 {d.contractId}</span>
        <Link className="bd" href={`/admin/inquiries/${d.inquiryId}/contract`}>계약 내용 화면</Link>
        <span className="bd">규칙 v{d.feeRuleVersion} 스냅샷</span>
        {appliedVersion(d) !== null && <span className="bd pending">배분: 규칙 v{appliedVersion(d)} 적용</span>}
        {d.feeCollectedFrom && <span className="bd">수수료 받는 쪽: {d.feeCollectedFrom === "BOTH" ? "양쪽" : SIDE_KO[d.feeCollectedFrom] ?? d.feeCollectedFrom}</span>}
        {!d.live && <span className="bd miss">대체된 계약</span>}
        {locked && <span className="bd approved">지급(결산)에 포함됨 · 수정 불가</span>}
      </p>
      {msg && <p className="msg-ok" role="status">{msg}</p>}
      {d.fees.length === 0 && <p className="fine">계산된 중개보수가 없습니다.</p>}
      <div className="rs-grid">
        {d.fees.map((f) => <FeeCard key={f.id} f={persistedFeeView(mergedFee(f))} sharesTitle={f.side === "AD_FEE" ? "광고료 배분 (부가세 제외 금액 기준)" : `${SIDE_KO[f.side] ?? f.side} 배분`} />)}
      </div>
      {d.override && (
        <div className="rs-note">
          <b>운영자 예외 적용 중</b> · 사유: {d.override.reason ?? "—"} · {fmtKst(d.override.at)}
        </div>
      )}
      {rulesMissing && !locked && (
        <div className="rs-note warn">
          <b>배분 규칙 없음</b> — 계약 당시 규칙에 이 거래 종류의 배분이 없었습니다. 설정에서 배분 규칙을 입력한 뒤 &lsquo;현재 규칙 적용&rsquo;을 누르면 지금 규칙으로 배분합니다(사유 기록).
          <div className="acts-row" style={{ marginTop: 6 }}>
            <label style={{ flex: 1, minWidth: 220 }}><span className="sr-only">현재 규칙 적용 사유</span><input value={applyReason} maxLength={300} onChange={(e) => setApplyReason(e.target.value)} placeholder="사유 (예: 매매 배분 규칙 입력 후 적용)" /></label>
            <button className="mini pri" disabled={busy} onClick={applyCurrent}>현재 규칙 적용</button>
            <Link className="mini" href="/admin/settings">설정으로</Link>
          </div>
        </div>
      )}
      <ErrorBox error={err} />
      {!locked && !editing && <div className="acts-row" style={{ marginTop: 8 }}><button className="mini" onClick={() => { setMsg(null); setEditing(true); }}>건별 예외 배분 수정</button></div>}
      {editing && (
        <OverrideEditor
          d={d}
          url={url}
          onCancel={() => setEditing(false)}
          onSaved={(r, text) => {
            setEditing(false);
            after(r, text);
          }}
        />
      )}
      {d.overrideHistory.length > 0 && (
        <details style={{ marginTop: 8 }}>
          <summary className="rs-summary">예외 변경 이력 {d.overrideHistory.length}건</summary>
          <ul className="hist">{d.overrideHistory.map((h) => <li key={h.id}>{fmtKst(h.at)} · {h.reason}{h.after === null ? " (예외 해제)" : ""}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

interface OvRow { payerSide: string; partyTypeId: string; pct: string; accountKind: string; accountId: string }

function OverrideEditor({ d, url, onCancel, onSaved }: { d: ContractDetail; url: string; onCancel: () => void; onSaved: (r: { contract: ContractDetail; warnings: string[] }, text: string) => void }) {
  // ad-fee contracts: only the ad fee split / amount can be overridden (the brokerage fee is a reference)
  const sides = d.fees.filter((f) => !f.reference).map((f) => f.side);
  const [parties, setParties] = useState<PartyType[]>([]);
  useEffect(() => {
    api<{ items: PartyType[] }>("/api/admin/party-types?active=1").then((x) => setParties(x.items.filter((p) => p.resolver !== "PRODUCT_SUPPLIER")), () => {});
  }, []);
  const [rows, setRows] = useState<OvRow[]>(() => {
    const out: OvRow[] = [];
    for (const f of d.fees.filter((x) => !x.reference)) {
      for (const s of f.splits) {
        const ex = out.find((r) => r.payerSide === f.side && r.partyTypeId === s.partyTypeId && r.accountId === (s.accountId ?? ""));
        if (ex) ex.pct = bpToInput((parsePct(ex.pct) ?? 0) + s.ratioBp);
        else if (s.ratioBp > 0) out.push({ payerSide: f.side, partyTypeId: s.partyTypeId, pct: bpToInput(s.ratioBp), accountKind: s.accountKind ?? "", accountId: s.accountId ?? "" });
      }
    }
    return out;
  });
  const [fees, setFees] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const resolverOf = (id: string) => parties.find((p) => p.id === id)?.resolver;

  async function save(clear: boolean) {
    setErr(null);
    try {
      if (!reason.trim()) throw new Error("사유를 입력하세요 (필수).");
      let override: unknown = null;
      if (!clear) {
        const splits = rows.map((r, i) => {
          if (!r.partyTypeId) throw new Error(`${i + 1}번째 행: 당사자 유형을 고르세요.`);
          const bp = parsePct(r.pct);
          if (bp === null) throw new Error(`${i + 1}번째 행: 비율을 0~100(%)로 입력하세요.`);
          const res = resolverOf(r.partyTypeId);
          const row: Record<string, unknown> = { payerSide: r.payerSide, partyTypeId: r.partyTypeId, ratioBp: bp };
          if (res === "MANUAL") {
            if (!r.accountKind || !r.accountId.trim()) throw new Error(`${i + 1}번째 행: 이 당사자 유형은 받을 계정(종류·ID)이 필요합니다.`);
            row.accountKind = r.accountKind;
            row.accountId = r.accountId.trim();
          } else if (res !== "PLATFORM" && r.accountId.trim()) {
            row.accountId = r.accountId.trim();
          }
          return row;
        });
        for (const s of sides) {
          const sum = splits.filter((x) => x.payerSide === s).reduce((a, x) => a + (x.ratioBp as number), 0);
          if (splits.some((x) => x.payerSide === s) && sum !== 10000) throw new Error(`${SIDE_KO[s] ?? s}: 합계가 ${pctBp(sum)}입니다. 100%가 되어야 합니다.`);
        }
        const feeAmounts = Object.fromEntries(Object.entries(fees).filter(([, v]) => v !== "").map(([k, v]) => [k, Number(v)]));
        override = { splits, ...(Object.keys(feeAmounts).length ? { feeAmounts } : {}) };
      }
      setBusy(true);
      const r = await api<{ contract: ContractDetail; warnings: string[] }>(`${url}/override`, { method: "POST", json: { override, reason: reason.trim() } });
      onSaved(r, clear ? "예외를 해제했습니다. 계약 당시 규칙으로 다시 계산했습니다." : "건별 예외 배분을 저장했습니다.");
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
  }

  return (
    <div className="rs-sub">
      <h3 style={{ marginTop: 0 }}>건별 예외 배분 <span className="lock">사유 필수 · 이력 남음</span></h3>
      {sides.map((side) => {
        const list = rows.map((r, i) => ({ r, i })).filter((x) => x.r.payerSide === side);
        const sum = list.reduce((a, x) => a + (parsePct(x.r.pct) ?? 0), 0);
        return (
          <fieldset key={side} className="rs-row rs-split">
            <legend>{SIDE_KO[side] ?? side}</legend>
            {list.length === 0 && <p className="fine" style={{ margin: 0 }}>행 없음 — 비워 두면 이 쪽은 계약 당시 규칙을 따릅니다.</p>}
            {list.map(({ r, i }) => {
              const res = resolverOf(r.partyTypeId);
              const set = (p: Partial<OvRow>) => setRows(rows.map((x, k) => (k === i ? { ...x, ...p } : x)));
              return (
                <div key={i} className="rs-srow">
                  <label><span className="sr-only">당사자 유형</span>
                    <select value={r.partyTypeId} onChange={(e) => set({ partyTypeId: e.target.value, accountKind: "", accountId: "" })}>
                      <option value="">당사자 유형</option>
                      {parties.map((p) => <option key={p.id} value={p.id}>{p.nameKo}</option>)}
                    </select>
                  </label>
                  <label className="rs-pct"><span className="sr-only">비율(%)</span><input inputMode="decimal" value={r.pct} onChange={(e) => set({ pct: e.target.value })} /><span aria-hidden="true">%</span></label>
                  {res === "MANUAL" && (
                    <label><span className="sr-only">계정 종류</span>
                      <select value={r.accountKind} onChange={(e) => set({ accountKind: e.target.value })}>
                        <option value="">계정 종류</option>
                        {Object.entries(ACCOUNT_KIND_KO).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
                      </select>
                    </label>
                  )}
                  {res && res !== "PLATFORM" && (
                    <label><span className="sr-only">받을 계정 ID</span><input value={r.accountId} maxLength={40} placeholder={res === "MANUAL" ? "계정 ID" : "계정 ID (비우면 자동)"} onChange={(e) => set({ accountId: e.target.value })} /></label>
                  )}
                  <button type="button" className="mini sm" onClick={() => setRows(rows.filter((_, k) => k !== i))} aria-label={`${SIDE_KO[side]} 행 삭제`}>삭제</button>
                </div>
              );
            })}
            <div className="acts-row">
              <button type="button" className="mini sm" onClick={() => setRows([...rows, { payerSide: side, partyTypeId: "", pct: "", accountKind: "", accountId: "" }])}>＋ 행 추가</button>
              <span className={list.length === 0 || sum === 10000 ? "rs-sum ok" : "rs-sum bad"} aria-live="polite">합계 {pctBp(sum)}</span>
            </div>
            <label>{side === "AD_FEE" ? "광고료 정정 (원, 부가세 별도 · 선택, 입금 기록 전에만)" : "중개보수 직접 입력 (원, 선택 · 비우면 요율로 계산)"}
              <input inputMode="numeric" className="money" value={withCommas(fees[side] ?? "")} onChange={(e) => setFees({ ...fees, [side]: digitsOnly(e.target.value) })} />
            </label>
          </fieldset>
        );
      })}
      <label style={{ marginTop: 8 }}>사유 *<input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="예: 매매 건별 협의 — 중개사 50 / 플랫폼 50" aria-required="true" /></label>
      <div className="acts-row" style={{ marginTop: 8 }}>
        <button className="mini pri" disabled={busy} onClick={() => save(false)}>예외 저장</button>
        {d.override && <button className="mini" disabled={busy} onClick={() => save(true)}>예외 해제</button>}
        <button className="mini" disabled={busy} onClick={onCancel}>취소</button>
      </div>
      <ErrorBox error={err} />
    </div>
  );
}

// ───────────────────────────── 기간별 · 업체별 ─────────────────────────────

interface SummaryRow extends Record<ShareStatus, number> { key: string; label: string; count: number; total: number }
interface Summary {
  groupBy: string; period: Period; rows: SummaryRow[];
  totals: Record<ShareStatus, number> & { total: number; count: number };
  unsplitFees: { count: number; contracts: number; amount: number; byStatus: { RULES_MISSING: number; BRACKET_MISSING: number } };
}

function SummaryTab() {
  const [period, setPeriod] = useState<Period>(() => periodFor("this"));
  const [groupBy, setGroupBy] = useState<"month" | "party" | "account">("party");
  const [s, setS] = useState<Summary | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    const q = new URLSearchParams({ groupBy, from: period.from, to: period.to });
    api<Summary>(`/api/admin/settlement/summary?${q}`).then(
      (x) => {
        if (!live) return;
        setS(x);
        setErr(null);
      },
      (e) => live && setErr(e),
    );
    return () => {
      live = false;
    };
  }, [groupBy, period]);
  return (
    <section className="asec" aria-labelledby="sm-h">
      <h2 id="sm-h">기간별 · 업체별 요약</h2>
      <PeriodFields value={period} onChange={setPeriod} />
      <RsTabs label="묶는 기준" value={groupBy} onChange={setGroupBy} tabs={[["month", "월별"], ["party", "당사자 유형별"], ["account", "업체(계정)별"]]} />
      <ErrorBox error={err} />
      {s && s.unsplitFees.count > 0 && (
        <div className="rs-note warn" role="alert">
          배분되지 않은 중개보수 {s.unsplitFees.count}건 (계약 {s.unsplitFees.contracts}건, {won(s.unsplitFees.amount)}) — 규칙 없음 {s.unsplitFees.byStatus.RULES_MISSING}건, 요율 구간 없음 {s.unsplitFees.byStatus.BRACKET_MISSING}건. &lsquo;건별&rsquo;에서 처리하세요.
        </div>
      )}
      {s && (
        <div className="tblwrap">
          <table className="tbl">
            <caption className="sr-only">정산 요약 {s.period.from} ~ {s.period.to}</caption>
            <thead>
              <tr>
                <th scope="col">{groupBy === "month" ? "월" : groupBy === "party" ? "당사자 유형" : "업체(계정)"}</th>
                <th scope="col">건수</th>
                {STATUS_ORDER.map((st) => <th key={st} scope="col">{SHARE_STATUS_KO[st]}</th>)}
                <th scope="col">합계</th>
              </tr>
            </thead>
            <tbody>
              {s.rows.length === 0 && <tr><td colSpan={STATUS_ORDER.length + 3} className="fine">이 기간의 배분 몫이 없습니다.</td></tr>}
              {s.rows.map((r) => (
                <tr key={r.key}>
                  <td>{r.label}</td>
                  <td className="money">{r.count}</td>
                  {STATUS_ORDER.map((st) => <td key={st} className="money nw">{r[st] ? won(r[st]) : "—"}</td>)}
                  <td className="money nw"><b>{won(r.total)}</b></td>
                </tr>
              ))}
              {s.rows.length > 0 && (
                <tr className="rs-total">
                  <td><b>합계</b></td>
                  <td className="money">{s.totals.count}</td>
                  {STATUS_ORDER.map((st) => <td key={st} className="money nw">{won(s.totals[st])}</td>)}
                  <td className="money nw"><b>{won(s.totals.total)}</b></td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <p className="fine">기준: 광고료 전액 입금이 확인된 달 (이전 방식 계약은 대금 집행 완료일). 그 전 건은 계약일 기준 &lsquo;예상&rsquo;. 플랫폼 보유는 지급하지 않는 몫입니다.</p>
    </section>
  );
}

// ───────────────────────────── 광고료 입금 ─────────────────────────────

interface AdItem {
  inquiryId: string; listingNo: string; officeName: string | null; contractDate: string; confirmedAt: string | null;
  adFee: number; vat: number; total: number; paid: number; remaining: number; inPayout: boolean;
  payment: AdFeePaymentView | null;
  shares: { partyCode: string; partyName: string; ratioBp: number; amount: number; isRemainder: boolean; roundingAmount: number; note: string | null; accountName: string | null }[];
}
type AdTab = "unpaid" | "awaiting" | "partial" | "received";
interface AdList { status: AdTab; counts: Record<AdTab, number>; items: AdItem[]; totals: { count: number; adFee: number; vat: number; total: number; paid: number; remaining: number } }
const AD_TAB_KO: Record<AdTab, string> = { unpaid: "미수", awaiting: "입금 대기", partial: "일부 입금", received: "입금 완료" };

/** 광고료 입금 대기 / 일부 입금 / 입금 완료 — record (partial) payments and cancel a wrong record here or on the contract page */
function AdFeesTab() {
  const [status, setStatus] = useState<AdTab>("unpaid");
  const [period, setPeriod] = useState<Period>(() => periodFor("this"));
  const [d, setD] = useState<AdList | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => {
    // the period also scopes the 입금 완료 count shown on its tab
    const q = new URLSearchParams({ status, from: period.from, to: period.to });
    try {
      setD(await api<AdList>(`/api/admin/settlement/ad-fees?${q}`));
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, [status, period]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on filter change
    load();
  }, [load]);
  return (
    <section className="asec" aria-labelledby="ad-h">
      <h2 id="ad-h">광고료 입금 <span className="lock">{AD_PAY_RULE}</span></h2>
      <RsTabs label="광고료 상태" value={status} onChange={(t) => { setStatus(t); setOpen(null); setMsg(null); }} tabs={(["unpaid", "awaiting", "partial", "received"] as const).map((t) => [t, `${AD_TAB_KO[t]}${d ? ` ${d.counts[t]}` : ""}`])} />
      {status === "unpaid" && <p className="fine" style={{ marginTop: 0 }}>미수 = 입금 대기 + 일부 입금 (아직 다 받지 못한 광고료)</p>}
      {status === "received" && <PeriodFields value={period} onChange={setPeriod} />}
      {status === "received" && <p className="fine" style={{ marginTop: 0 }}>기간: 전액 입금이 확인된 날(마지막 입금일) 기준</p>}
      {msg && <p className="msg-ok" role="status">{msg}</p>}
      <ErrorBox error={err} />
      {d && d.items.length === 0 && (
        <p className="empty">{status === "unpaid" ? "받지 못한 광고료가 없습니다." : status === "awaiting" ? "입금을 기다리는 광고료가 없습니다." : status === "partial" ? "일부만 입금된 광고료가 없습니다." : "이 기간에 전액 입금된 광고료가 없습니다."}</p>
      )}
      {d && d.items.length > 0 && (
        <div className="tblwrap">
          <table className="tbl">
            <caption className="sr-only">광고료 {AD_TAB_KO[status]} 목록</caption>
            <thead>
              <tr>
                <th scope="col">물건 · 사무소</th><th scope="col">계약일</th><th scope="col">광고료</th><th scope="col">부가세</th><th scope="col">합계</th>
                <th scope="col">입금액</th><th scope="col">남은 금액</th>
                <th scope="col">{status === "awaiting" ? "계약 확인" : status === "partial" ? "마지막 입금" : status === "unpaid" ? "상태" : "전액 입금"}</th><th scope="col"><span className="sr-only">처리</span></th>
              </tr>
            </thead>
            <tbody>
              {d.items.map((i) => {
                const last = i.payment?.receipts.at(-1) ?? null;
                return (
                  <Fragment key={i.inquiryId}>
                    <tr>
                      <td className="nw"><b translate="no">{i.listingNo}</b><div className="fine">{i.officeName ?? "—"}</div></td>
                      <td className="nw">{i.contractDate}</td>
                      <td className="money nw">{won(i.adFee)}</td>
                      <td className="money nw">{won(i.vat)}</td>
                      <td className="money nw"><b>{won(i.total)}</b></td>
                      <td className="money nw">{won(i.paid)}{i.payment && i.payment.receipts.length > 1 && <div className="fine">{i.payment.receipts.length}회</div>}</td>
                      <td className="money nw">{i.remaining > 0 ? <b>{won(i.remaining)}</b> : won(0)}</td>
                      <td className="nw">
                        {status === "unpaid" ? (last ? <>{AD_PAY_KO.PARTIAL}<div className="fine">마지막 입금 {last.receivedOn}</div></> : <>입금 대기<div className="fine">확인 {fmtKst(i.confirmedAt)}</div></>)
                          : status === "awaiting" ? fmtKst(i.confirmedAt)
                          : status === "partial" ? (last ? <>{last.receivedOn}<div className="fine">{AD_METHOD_KO[last.method] ?? last.method}</div></> : "—")
                          : <>{i.payment?.paidInFullOn ?? "—"}<div className="fine">정산 월 {i.payment?.settleMonth ?? "—"}{i.inPayout ? " · 지급에 포함" : ""}</div></>}
                      </td>
                      <td className="nw">
                        <button className="mini sm" aria-expanded={open === i.inquiryId} onClick={() => setOpen(open === i.inquiryId ? null : i.inquiryId)}>
                          {open === i.inquiryId ? "닫기" : status === "received" ? "입금·배분 보기" : "입금 기록"}
                        </button>
                      </td>
                    </tr>
                    {open === i.inquiryId && (
                      <tr>
                        <td colSpan={9} className="rs-detail">
                          <AdShares i={i} />
                          {i.payment && (
                            <AdFeePaymentEditor
                              key={`${i.payment.paid}:${i.payment.receipts.length}`}
                              inquiryId={i.inquiryId}
                              p={i.payment}
                              locked={i.inPayout}
                              onChanged={async (m) => { setMsg(`${i.listingNo}: ${m}`); await load(); }}
                            />
                          )}
                          <p className="fine"><Link href={`/admin/inquiries/${i.inquiryId}/contract`}>계약 내용 화면</Link>에서도 입금을 기록하거나 취소할 수 있습니다 (지급 전까지).</p>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              <tr className="rs-total">
                <td colSpan={2}><b>합계 {d.totals.count}건</b></td>
                <td className="money nw">{won(d.totals.adFee)}</td>
                <td className="money nw">{won(d.totals.vat)}</td>
                <td className="money nw"><b>{won(d.totals.total)}</b></td>
                <td className="money nw">{won(d.totals.paid)}</td>
                <td className="money nw"><b>{won(d.totals.remaining)}</b></td>
                <td colSpan={2} />
              </tr>
            </tbody>
          </table>
        </div>
      )}
      <p className="fine">
        중개사가 광고료를 나눠서 보내면 받을 때마다 입금을 기록하세요. 합계(광고료 + 부가세)가 모두 들어오면 &lsquo;입금 완료&rsquo;가 되고, {AD_PAY_RULE}.
        광고료(부가세 제외)는 QR 매장 · 통역원 · 플랫폼으로 나눕니다. 받을 매장·통역원이 없으면 그 몫은 플랫폼이 가집니다.
      </p>
    </section>
  );
}

function AdShares({ i }: { i: AdItem }) {
  return (
    <div className="tblwrap" style={{ marginBottom: 8 }}>
      <table className="tbl">
        <caption className="rs-cap">광고료 {won(i.adFee)} 배분</caption>
        <thead><tr><th scope="col">받는 곳</th><th scope="col">받는 계정</th><th scope="col">비율</th><th scope="col">금액</th></tr></thead>
        <tbody>
          {i.shares.map((x, k) => (
            <tr key={k}>
              <td>{x.partyName}{x.isRemainder ? <span className="fine">{x.ratioBp > 0 ? ` (끝수 ${won(x.roundingAmount)} 포함)` : " (끝수)"}</span> : null}</td>
              <td>{x.accountName ?? (x.note === "UNRESOLVED_TO_PLATFORM" ? "없음 → 플랫폼" : "플랫폼")}</td>
              <td className="money">{pctBp(x.ratioBp)}</td>
              <td className="money">{won(x.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ───────────────────────────── 월별 광고료 합계 (세금계산서용) ─────────────────────────────

const VAT_TYPE_KO: Record<string, string> = { GENERAL: "일반과세자", SIMPLIFIED: "간이과세자" };
interface MonthlyRow {
  month: string; officeId: string; officeName: string | null; bizRegNo: string; representative: string; vatType: string | null; listingNos: string[]; contracts: number; adFee: number; vat: number; total: number; paid: number; unpaid: number }
interface Monthly { from: string; to: string; items: MonthlyRow[]; totals: { contracts: number; adFee: number; vat: number; total: number; paid: number; unpaid: number } }

/** per broker office per month: the figures for the monthly tax invoice (월합계 세금계산서) the platform issues */
function MonthlyInvoiceTab() {
  const [range, setRange] = useState(() => ({ from: kstThisMonth(), to: kstThisMonth() }));
  const [from, setFrom] = useState(range.from);
  const [to, setTo] = useState(range.to);
  const [d, setD] = useState<Monthly | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    api<Monthly>(`/api/admin/settlement/ad-fees/monthly?${new URLSearchParams(range)}`).then(
      (x) => {
        if (!live) return;
        setD(x);
        setErr(null);
      },
      (e) => live && setErr(e),
    );
    return () => {
      live = false;
    };
  }, [range]);
  const csvHref = `/api/admin/settlement/ad-fees/monthly?${new URLSearchParams({ ...range, format: "csv" })}`;
  const detailHref = `/api/admin/settlement/ad-fees/monthly?${new URLSearchParams({ ...range, format: "csv-detail" })}`;
  return (
    <section className="asec" aria-labelledby="inv-h">
      <h2 id="inv-h">월별 광고료 합계 (세금계산서용) <span className="lock">기준: 운영자가 계약을 확인한 달</span></h2>
      <p className="fine" style={{ marginTop: 0 }}>
        광고료는 중개사가 최종 결정합니다(앱의 중개보수 계산은 참고값). 세금계산서는 플랫폼이 중개사무소별로 월 단위 발행합니다.
        아래 금액을 보고 세금계산서를 따로 발행하세요(이 화면은 발행하지 않습니다). QR 매장·통역원 몫의 월 결산은 &lsquo;광고료 전액 입금된 달&rsquo;
        기준이라, 같은 계약이 두 화면에서 다른 달에 보일 수 있습니다.
      </p>
      <form
        className="filters"
        onSubmit={(e) => {
          e.preventDefault();
          if (from && to && from <= to) setRange({ from, to });
        }}
      >
        <label>시작 월<input type="month" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>끝 월<input type="month" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button className="mini" type="submit" disabled={!from || !to || from > to}>조회</button>
        {d && d.items.length > 0 && <a className="mini" href={csvHref} download>CSV 내려받기</a>}
        {d && d.items.length > 0 && <a className="mini" href={detailHref} download>계약별 CSV</a>}
      </form>
      <ErrorBox error={err} />
      {d && d.items.length === 0 && <p className="empty">이 기간에 운영자가 확인한 광고료 계약이 없습니다.</p>}
      {d && d.items.length > 0 && (
        <div className="tblwrap">
          <table className="tbl">
            <caption className="sr-only">월별 광고료 합계 {d.from} ~ {d.to}</caption>
            <thead>
              <tr>
                <th scope="col">월</th><th scope="col">중개사무소</th><th scope="col">사업자등록번호 · 대표자 · 과세 유형</th><th scope="col">계약 건수 · 물건 번호</th><th scope="col">광고료 (공급가액)</th><th scope="col">부가세</th>
                <th scope="col">합계</th><th scope="col">입금액</th><th scope="col">미수금</th>
              </tr>
            </thead>
            <tbody>
              {d.items.map((r) => (
                <tr key={`${r.month}|${r.officeId}`}>
                  <td className="nw">{r.month}</td>
                  <td>{r.officeName ?? r.officeId}</td>
                  <td className="nw">
                    {r.bizRegNo || <span className="bd miss">사업자등록번호 미입력</span>}
                    <div className="fine">{r.representative || "대표자 미입력"} · {r.vatType ? (VAT_TYPE_KO[r.vatType] ?? r.vatType) : "과세 유형 미입력"}</div>
                  </td>
                  <td className="money">{r.contracts}건<div className="fine" translate="no">{r.listingNos.join(", ")}</div></td>
                  <td className="money nw">{won(r.adFee)}</td>
                  <td className="money nw">{won(r.vat)}</td>
                  <td className="money nw"><b>{won(r.total)}</b></td>
                  <td className="money nw">{won(r.paid)}</td>
                  <td className="money nw">{r.unpaid > 0 ? <b>{won(r.unpaid)}</b> : won(0)}</td>
                </tr>
              ))}
              <tr className="rs-total">
                <td colSpan={3}><b>합계</b></td>
                <td className="money">{d.totals.contracts}건</td>
                <td className="money nw">{won(d.totals.adFee)}</td>
                <td className="money nw">{won(d.totals.vat)}</td>
                <td className="money nw"><b>{won(d.totals.total)}</b></td>
                <td className="money nw">{won(d.totals.paid)}</td>
                <td className="money nw"><b>{won(d.totals.unpaid)}</b></td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      <p className="fine">입금액은 그 계약들에 지금까지 들어온 금액(입금 날짜와 관계없음), 미수금은 합계에서 입금액을 뺀 금액입니다. 운영자가 확인한 계약만 셉니다(확인 대기·반려 제외).</p>
    </section>
  );
}
