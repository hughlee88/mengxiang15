"use client";

/**
 * 광고료 입금 (ADMIN, owner decision 2026-12-12: partial payments). Shows the total due (광고료 + 부가세), the amount
 * received so far and 남은 금액, the receipt records (each can be cancelled with a reason while no share of the contract
 * is in a payout) and the form for the next payment (default: the remaining amount). Used by the 부동산 정산 → 광고료
 * 입금 tab and the contract page.
 */
import { useState } from "react";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { AD_METHOD_KO, digitsOnly, kstToday, withCommas, won } from "./SettlementCommon";

export type AdPayStatus = "AWAITING" | "PARTIAL" | "PAID";
export interface AdFeeReceiptRow { id: string; receivedOn: string; amount: number; method: string; reference: string | null; recordedBy: string | null; recordedAt: string | null }
export interface AdFeePaymentView {
  status: AdPayStatus; total: number; paid: number; remaining: number; paidInFullOn: string | null; settleMonth: string | null; receipts: AdFeeReceiptRow[];
}
export const AD_PAY_KO: Record<AdPayStatus, string> = { AWAITING: "입금 대기", PARTIAL: "일부 입금", PAID: "입금 완료" };
export const AD_PAY_BD: Record<AdPayStatus, string> = { AWAITING: "pending", PARTIAL: "miss", PAID: "approved" };
/** the rule, said the same way on every screen */
export const AD_PAY_RULE = "전액 입금이 확인된 달에 QR 매장·통역원 몫이 정산됩니다";

/** "입금 3,000원 / 남은 금액 …" summary line */
export function AdPaySummary({ p }: { p: AdFeePaymentView }) {
  return (
    <p className="badges" style={{ margin: "0 0 8px" }}>
      <span className={`bd ${AD_PAY_BD[p.status]}`}>{AD_PAY_KO[p.status]}</span>
      <span className="bd">합계 <b>{won(p.total)}</b></span>
      <span className="bd">입금 <b>{won(p.paid)}</b></span>
      <span className="bd">남은 금액 <b>{won(p.remaining)}</b></span>
      {p.paidInFullOn && <span className="bd approved">전액 입금 {p.paidInFullOn} · 정산 월 {p.settleMonth}</span>}
    </p>
  );
}

/**
 * Receipts + undo + record form. `locked`: an ad-fee share is in a payout → no undo, no new receipt (it is fully paid
 * anyway). `onChanged(msg)` after every successful change (reload the caller's data there).
 */
export function AdFeePaymentEditor({ inquiryId, p, locked, onChanged }: { inquiryId: string; p: AdFeePaymentView; locked: boolean; onChanged: (msg: string) => void | Promise<void> }) {
  const url = `/api/inquiries/${encodeURIComponent(inquiryId)}/contract-submission/ad-fee-receipt`;
  const [today] = useState(kstToday);
  const [on, setOn] = useState(today);
  const [amount, setAmount] = useState(p.remaining > 0 ? String(p.remaining) : "");
  const [method, setMethod] = useState("TRANSFER");
  const [ref, setRef] = useState("");
  const [undoing, setUndoing] = useState<string | null>(null);
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  async function run(fn: () => Promise<string>) {
    setErr(null);
    setBusy(true);
    try {
      const msg = await fn();
      await onChanged(msg);
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
  }
  const amt = amount ? Number(amount) : 0;
  const tooMuch = amt > p.remaining;
  return (
    <div>
      <AdPaySummary p={p} />
      {p.receipts.length > 0 && (
        <div className="tblwrap" style={{ marginBottom: 8 }}>
          <table className="tbl">
            <caption className="rs-cap">입금 기록 {p.receipts.length}건</caption>
            <thead><tr><th scope="col">입금일</th><th scope="col">입금액</th><th scope="col">방법 · 참고</th><th scope="col"><span className="sr-only">취소</span></th></tr></thead>
            <tbody>
              {p.receipts.map((r) => (
                <tr key={r.id}>
                  <td className="nw">{r.receivedOn}</td>
                  <td className="money nw">{won(r.amount)}</td>
                  <td>{AD_METHOD_KO[r.method] ?? r.method}{r.reference ? <div className="fine">{r.reference}</div> : null}</td>
                  <td className="nw">
                    {locked ? (
                      <span className="fine">지급에 포함됨</span>
                    ) : undoing === r.id ? (
                      <span className="acts-row">
                        <label className="sr-only" htmlFor={`undo-${r.id}`}>취소 사유</label>
                        <input id={`undo-${r.id}`} value={why} maxLength={300} onChange={(e) => setWhy(e.target.value)} placeholder="취소 사유 (예: 다른 계약의 입금)" />
                        <button
                          className="mini"
                          disabled={busy}
                          onClick={() => {
                            if (!why.trim()) return setErr(new Error("취소 사유를 입력하세요."));
                            return run(async () => {
                              await api(`${url}/undo`, { method: "POST", json: { receiptId: r.id, reason: why.trim() } });
                              setUndoing(null);
                              setWhy("");
                              return `${r.receivedOn} 입금 기록(${won(r.amount)})을 취소했습니다.`;
                            });
                          }}
                        >
                          취소 확정
                        </button>
                        <button className="mini" disabled={busy} onClick={() => setUndoing(null)}>닫기</button>
                      </span>
                    ) : (
                      <button className="mini sm" disabled={busy} onClick={() => { setUndoing(r.id); setWhy(""); }}>기록 취소</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {locked && <p className="rs-note">이 광고료의 배분 몫이 이미 월 결산(지급)에 포함되어 입금 기록을 취소할 수 없습니다.</p>}
      {!locked && p.remaining > 0 && (
        <div className="rs-sub">
          <h3 style={{ marginTop: 0 }}>{p.paid > 0 ? "나머지 입금 기록" : "광고료 입금 기록"}</h3>
          <div className="filters">
            <label>입금일 (한국 날짜)<input type="date" value={on} max={today} onChange={(e) => setOn(e.target.value)} /></label>
            <label>입금액 (원)<input className="money" inputMode="numeric" value={withCommas(amount)} onChange={(e) => setAmount(digitsOnly(e.target.value))} aria-invalid={tooMuch || undefined} /></label>
            <label>입금 방법
              <select value={method} onChange={(e) => setMethod(e.target.value)}>
                {Object.entries(AD_METHOD_KO).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
              </select>
            </label>
            <label>참고 (선택)<input value={ref} maxLength={200} onChange={(e) => setRef(e.target.value)} placeholder="입금자명, 통장 메모 등" /></label>
            <button
              className="mini pri"
              disabled={busy || !on || amt <= 0 || tooMuch}
              onClick={() =>
                run(async () => {
                  const x = await api<{ completed: boolean; warnings: string[] }>(url, { method: "POST", json: { receivedOn: on, amount, method, ...(ref.trim() ? { reference: ref.trim() } : {}) } });
                  const closed = x.warnings.find((w) => w.startsWith("MONTH_ALREADY_CLOSED:"));
                  setRef("");
                  return x.completed
                    ? `전액 입금을 기록했습니다. QR 매장·통역원 몫이 지급 대상이 됩니다.${closed ? ` ${closed.split(":")[1]}은 이미 결산한 달이라 '다시 결산'을 해야 지급 건에 들어갑니다.` : ""}`
                    : `일부 입금 ${won(amt)}을 기록했습니다. 남은 금액 ${won(p.remaining - amt)}.`;
                })
              }
            >
              입금 기록
            </button>
          </div>
          {tooMuch ? (
            <p className="missing" role="alert">입금액이 남은 금액 {won(p.remaining)}보다 많습니다.</p>
          ) : (
            <p className="fine">나눠서 받은 경우 받을 때마다 기록하세요. 남은 금액은 {won(p.remaining)}입니다. {AD_PAY_RULE}.</p>
          )}
        </div>
      )}
      <ErrorBox error={err} />
    </div>
  );
}
