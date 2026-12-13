"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiErr } from "./api";
import { ErrorBox } from "./ErrorBox";
import { fmtKst, kstThisMonth, prevMonth, won } from "./SettlementCommon";
import { kstLocalInput, kstLocalToIso } from "./OrderLabels";

/** where to send a payout (server: settlement/payee-bank.ts) */
export type PayeeBankView = { status: "REGISTERED"; bankName: string; accountMasked: string; holder: string } | { status: "MISSING" } | { status: "EXTERNAL" };
type RevealTarget = { accountKind: string; accountId: string } | { shopSupplierId: string };
type RevealResult = { registered: boolean; external?: boolean; bankName?: string; bankAccount?: string; holder?: string; memo?: string };

/**
 * 받을 계좌: bank + masked number (last 4) + holder, '계좌 미등록', or '계좌: 앱 밖에서 관리' (assigned interpreters).
 * '전체 번호 보기' reads the full number (PII-logged on the server). `memo`: 상품 공급자 account memo (digits masked).
 */
export function PayeeBankCell({ bank, memo, target, label }: { bank?: PayeeBankView; memo?: string | null; target: RevealTarget; label: string }) {
  const [full, setFull] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  if (bank?.status === "EXTERNAL") return <span className="fine">계좌: 앱 밖에서 관리</span>;
  const masked = bank ? (bank.status === "REGISTERED" ? `${bank.bankName} ${bank.accountMasked}${bank.holder ? ` · ${bank.holder}` : ""}` : null) : (memo ?? null);
  if (!masked) return <span className="bd miss">계좌 미등록</span>;
  async function reveal() {
    setErr(null);
    setBusy(true);
    try {
      const r = await api<RevealResult>("/api/admin/settlement/payee-bank", { method: "POST", json: target });
      setFull(r.memo !== undefined ? r.memo || "계좌 미등록" : r.registered ? `${r.bankName} ${r.bankAccount}${r.holder ? ` · ${r.holder}` : ""}` : "계좌 미등록");
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
  }
  return (
    <span className="nw">
      <span translate="no">{full ?? masked}</span>{" "}
      {full === null
        ? <button type="button" className="mini sm" disabled={busy} onClick={reveal} aria-label={`${label} 계좌 전체 번호 보기`}>전체 번호 보기</button>
        : <button type="button" className="mini sm" onClick={() => setFull(null)} aria-label={`${label} 계좌 번호 가리기`}>가리기</button>}
      {err ? <span className="fine" role="alert" style={{ color: "var(--errInk)" }}> 불러오지 못했습니다: {String((err as Error)?.message ?? err)}</span> : null}
    </span>
  );
}

interface Payout {
  id: string; month: string; seq: number; partyTypeId: string; partyCode: string; partyName: string; accountKind: string; accountId: string; accountName: string | null; bank: PayeeBankView;
  total: number; shareCount: number; dueDate: string; status: "PENDING" | "PAID" | "CANCELLED"; paidAt: string | null; paidBy: string | null; bankRef: string | null; memo: string | null;
}
interface Closing { id: string; month: string; closedAt: string; closedBy: string; reopenCount: number; lastReopenAt: string | null }
interface MonthView {
  month: string; closing: Closing | null; payouts: Payout[];
  totals: { all: number; pending: number; paid: number };
  notInPayout: { count: number; amount: number };
  unresolvedShares: { count: number; amount: number };
}
interface CloseResult { month: string; dueDate: string; dueDateWeekend: boolean; dueDateNote: string; createdPayoutIds: string[]; removedPendingPayouts: number; unresolvedShares: { count: number; amount: number } }

const PAYOUT_KO: Record<Payout["status"], string> = { PENDING: "지급 대기", PAID: "지급 완료", CANCELLED: "취소" };
const isWeekend = (ymd: string) => [0, 6].includes(new Date(`${ymd}T00:00:00Z`).getUTCDay());

function closeErrorKo(e: unknown): unknown {
  if (!(e instanceof ApiErr)) return e;
  if (e.code === "MONTH_NOT_ENDED") {
    const end = (e.details as { endsAt?: string } | undefined)?.endsAt;
    return new Error(`아직 끝나지 않은 달은 결산할 수 없습니다.${end ? ` ${fmtKst(end)} 이후에 결산하세요.` : ""}`);
  }
  if (e.code === "MONTH_ALREADY_CLOSED") {
    const d = e.details as { closedAt?: string; payouts?: number } | undefined;
    return new Error(`이미 결산한 달입니다 (${d?.closedAt ? fmtKst(d.closedAt) : ""}, 지급 ${d?.payouts ?? 0}건). 결산 뒤 광고료 전액 입금(이전 방식: 대금 집행)이 기록된 건을 넣으려면 '다시 결산'을 누르세요.`);
  }
  return e;
}

/** 월 결산: month picker → close (→ payouts) / reopen, payouts list + 지급 처리 dialog. ADMIN */
export function PayoutMonth() {
  const [month, setMonth] = useState(() => prevMonth(kstThisMonth()));
  const [v, setV] = useState<MonthView | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [due, setDue] = useState<CloseResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [paying, setPaying] = useState<Payout | null>(null);

  const seq = useRef(0);
  const load = useCallback(async () => {
    const my = ++seq.current; // ignore responses for a previously picked month
    try {
      const r = await api<MonthView>(`/api/admin/settlement/payouts?month=${month}`);
      if (my === seq.current) setV(r);
    } catch (e) {
      if (my === seq.current) setErr(e);
    }
  }, [month]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on month change
    load();
  }, [load]);

  async function close(reopen: boolean) {
    if (reopen && !window.confirm(`${month} 결산을 다시 합니다. 지급 대기 중인 지급 건(${won(v?.totals.pending ?? 0)})은 지우고 다시 만들며, 지급 완료된 건은 그대로 둡니다. 계속할까요?`)) return;
    setErr(null);
    setMsg(null);
    setBusy(true);
    try {
      const r = await api<CloseResult>("/api/admin/settlement/close", { method: "POST", json: reopen ? { month, reopen: true } : { month } });
      setDue(r);
      setMsg(`${month} ${reopen ? "다시 결산" : "결산"}했습니다. 지급 건 ${r.createdPayoutIds.length}건 생성${r.removedPendingPayouts ? `, 이전 지급 대기 ${r.removedPendingPayouts}건 삭제` : ""}.`);
      await load();
    } catch (e) {
      setErr(closeErrorKo(e));
    }
    setBusy(false);
  }

  const dueDate = due?.dueDate ?? v?.payouts[0]?.dueDate ?? null;
  return (
    <section className="asec" aria-labelledby="m-h">
      <h2 id="m-h">월 결산 · 지급</h2>
      <div className="filters">
        <label>정산 월 (KST)<input type="month" value={month} max={kstThisMonth()} onChange={(e) => {
          if (!e.target.value) return;
          setErr(null);
          setMsg(null);
          setDue(null);
          setMonth(e.target.value);
        }} /></label>
        <button className="mini pri" disabled={busy || !!v?.closing} onClick={() => close(false)}>월 결산</button>
        <button className="mini" disabled={busy || !v?.closing} onClick={() => close(true)}>다시 결산</button>
        {v?.payouts.some((p) => p.status === "PENDING") && (
          <a className="mini" href={`/api/admin/settlement/payouts?${new URLSearchParams({ month, format: "transfer-csv" })}`} download title="지급 대기 건의 전체 계좌번호가 들어 있습니다. 내려받기는 개인정보 열람 기록에 남습니다.">이체 목록 CSV</a>
        )}
      </div>
      {msg && <p className="msg-ok" role="status">{msg}</p>}
      <ErrorBox error={err} />
      {v && (
        <>
          <div className="cards" style={{ marginBottom: 10 }}>
            <div className="card"><span className="fine">결산 상태</span><b style={{ fontSize: 18 }}>{v.closing ? "결산 완료" : "결산 전"}</b>{v.closing && <span className="fine">{fmtKst(v.closing.closedAt)}{v.closing.reopenCount ? ` · 재결산 ${v.closing.reopenCount}회` : ""}</span>}</div>
            <div className="card"><span className="fine">지급 합계</span><b style={{ fontSize: 18 }}>{won(v.totals.all)}</b><span className="fine">대기 {won(v.totals.pending)} · 완료 {won(v.totals.paid)}</span></div>
            <div className="card"><span className="fine">지급 건에 안 들어간 몫</span><b style={{ fontSize: 18 }}>{v.notInPayout.count}건</b><span className="fine">{won(v.notInPayout.amount)}</span></div>
            <div className="card"><span className="fine">받을 계정 없는 몫</span><b style={{ fontSize: 18 }}>{v.unresolvedShares.count}건</b><span className="fine">{won(v.unresolvedShares.amount)}</span></div>
          </div>
          {dueDate && (
            <p className={isWeekend(dueDate) ? "rs-note warn" : "fine"}>
              지급 기한 <b>{dueDate}</b>
              {due ? ` · ${due.dueDateNote}` : isWeekend(dueDate) ? " · 지급 기한이 주말입니다. 날짜는 옮기지 않았습니다(공휴일도 같음) — 직전 영업일 지급을 권장합니다." : " · 주말·공휴일이어도 지급 기한 날짜는 옮기지 않습니다."}
            </p>
          )}
          {v.closing && v.notInPayout.count > 0 && <div className="rs-note warn">결산 뒤에 광고료 전액 입금(이전 방식: 대금 집행)이 기록된 몫이 {v.notInPayout.count}건 있습니다. &lsquo;다시 결산&rsquo;을 누르면 지급 건에 들어갑니다.</div>}
          {v.unresolvedShares.count > 0 && <div className="rs-note warn">받을 계정이 없어 지급할 수 없는 몫이 {v.unresolvedShares.count}건 있습니다. &lsquo;건별&rsquo;에서 예외 배분으로 받을 계정을 지정하세요.</div>}
          {v.payouts.length === 0 ? (
            <p className="empty">{v.closing ? "이 달에 지급할 건이 없습니다." : "아직 결산하지 않았습니다. 달이 끝난 뒤 '월 결산'을 누르면 지급 건이 만들어집니다."}</p>
          ) : (
            <div className="tblwrap">
              <table className="tbl">
                <caption className="sr-only">{month} 지급 목록</caption>
                <thead><tr><th scope="col">당사자</th><th scope="col">받는 곳</th><th scope="col">받을 계좌</th><th scope="col">몫 수</th><th scope="col">금액</th><th scope="col">지급 기한</th><th scope="col">상태</th><th scope="col"><span className="sr-only">작업</span></th></tr></thead>
                <tbody>
                  {v.payouts.map((p) => (
                    <tr key={p.id}>
                      <td>{p.partyName}{p.seq > 1 ? <span className="fine"> ({p.seq}차)</span> : null}</td>
                      <td>{p.accountName ?? p.accountId}</td>
                      <td><PayeeBankCell bank={p.bank} target={{ accountKind: p.accountKind, accountId: p.accountId }} label={p.accountName ?? p.partyName} /></td>
                      <td className="money">{p.shareCount}</td>
                      <td className="money nw"><b>{won(p.total)}</b></td>
                      <td className="nw">{p.dueDate}{isWeekend(p.dueDate) ? <span className="bd mt" style={{ marginLeft: 4 }}>주말</span> : null}</td>
                      <td className="nw">
                        <span className={`bd ${p.status === "PAID" ? "approved" : p.status === "PENDING" ? "pending" : "hidden"}`}>{PAYOUT_KO[p.status]}</span>
                        {p.status === "PAID" && <div className="fine">{fmtKst(p.paidAt)} · {p.bankRef}{p.memo ? ` · ${p.memo}` : ""}</div>}
                      </td>
                      <td>{p.status === "PENDING" && <button className="mini sm pri" onClick={() => setPaying(p)} aria-label={`${p.partyName} ${p.accountName ?? ""} 지급 처리`}>지급 처리</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      <p className="fine">결산 단위: 광고료 전액 입금이 확인된 달 (이전 방식 계약은 대금 집행 완료일). 지급 처리는 되돌릴 수 없습니다.</p>
      {paying && (
        <PayDialog
          p={paying}
          onClose={() => setPaying(null)}
          onPaid={async (p) => {
            setPaying(null);
            setMsg(`${p.partyName} ${p.accountName ?? ""} ${won(p.total)} 지급 처리했습니다.`);
            await load();
          }}
        />
      )}
    </section>
  );
}

const nowLocal = () => kstLocalInput();

function PayDialog({ p, onClose, onPaid }: { p: Payout; onClose: () => void; onPaid: (p: Payout) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [paidAt, setPaidAt] = useState(nowLocal);
  const [bankRef, setBankRef] = useState("");
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  async function pay() {
    setErr(null);
    if (!paidAt) return setErr(new Error("지급 일시를 입력하세요."));
    if (!bankRef.trim()) return setErr(new Error("이체 참조 번호(은행 거래 번호 등)를 입력하세요."));
    if (!window.confirm(`${p.month} 결산 · ${p.partyName} ${p.accountName ?? ""} ${won(p.total)}을 지급 완료로 기록합니다. 되돌릴 수 없습니다. 계속할까요?`)) return;
    setBusy(true);
    try {
      const r = await api<Payout>(`/api/admin/payouts/${encodeURIComponent(p.id)}/pay`, { method: "POST", json: { paidAt: kstLocalToIso(paidAt), bankRef: bankRef.trim(), ...(memo.trim() ? { memo: memo.trim() } : {}) } });
      onPaid(r);
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  }

  return (
    <dialog ref={ref} className="rs-dialog" aria-labelledby="pay-h" onClose={onClose}>
      <h2 id="pay-h" style={{ fontSize: 17, margin: "0 0 8px" }}>지급 처리</h2>
      <p style={{ margin: "0 0 10px" }}>{p.partyName} · {p.accountName ?? p.accountId}<br /><b className="money">{won(p.total)}</b> ({p.month} 결산, 몫 {p.shareCount}건)</p>
      <p style={{ margin: "0 0 10px" }}>받을 계좌: <PayeeBankCell bank={p.bank} target={{ accountKind: p.accountKind, accountId: p.accountId }} label={p.accountName ?? p.partyName} /></p>
      <div style={{ display: "grid", gap: 8 }}>
        <label>지급 일시 (한국 시간) *<input type="datetime-local" value={paidAt} max={kstLocalInput()} onChange={(e) => setPaidAt(e.target.value)} /></label>
        <label>이체 참조 번호 *<input value={bankRef} maxLength={100} onChange={(e) => setBankRef(e.target.value)} placeholder="예: 농협 20270105-001" /></label>
        <label>메모 (선택)<input value={memo} maxLength={500} onChange={(e) => setMemo(e.target.value)} /></label>
      </div>
      <ErrorBox error={err} />
      <p className="fine">지급 완료로 바꾸면 되돌릴 수 없습니다.</p>
      <div className="acts-row">
        <button className="mini pri" disabled={busy} onClick={pay}>{busy ? "처리 중…" : "지급 완료로 기록"}</button>
        <button className="mini" disabled={busy} onClick={() => ref.current?.close()}>취소</button>
      </div>
    </dialog>
  );
}
