"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { listPartnerInvoices } from "@/server/commerce/partner-invoices";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { fmtDateTime } from "./labels";
import { OrderDialog } from "./OrderDialog";
import { INVOICE_STATUS_BD, INVOICE_STATUS_KO, PAY_METHODS, PAY_METHOD_KO, kstLocalInput, kstLocalToIso, kstMonth, parseWon, won } from "./OrderLabels";

type ListRes = Awaited<ReturnType<typeof listPartnerInvoices>>;
type Invoice = ListRes["items"][number];
interface Partner { id: string; name?: string; titleKo: string | null; status: string }

const partnerLabel = (p: Partner) => p.name || p.titleKo || p.id;

/** 광고비 (제휴 상점 월 정액): 청구 등록 · 입금 확인 · 취소(사유) · 합계. ADMIN. */
export function AdInvoiceList() {
  const [partners, setPartners] = useState<Partner[]>([]);
  const [month, setMonth] = useState("");
  const [partnerId, setPartnerId] = useState("");
  const [status, setStatus] = useState("");
  const [res, setRes] = useState<ListRes | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [create, setCreate] = useState(false);
  const [pay, setPay] = useState<Invoice | null>(null);
  const [voidInv, setVoidInv] = useState<Invoice | null>(null);

  useEffect(() => {
    api<{ items: Partner[] }>("/api/content/partners?take=100").then((d) => setPartners(d.items), setErr);
  }, []);

  const load = useCallback(async () => {
    const sp = new URLSearchParams();
    if (month) sp.set("month", month);
    if (partnerId) sp.set("partnerId", partnerId);
    if (status) sp.set("status", status);
    try {
      setRes(await api<ListRes>(`/api/admin/partner-invoices?${sp}`));
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, [month, partnerId, status]);
  useEffect(() => {
    const h = setTimeout(load, 0);
    return () => clearTimeout(h);
  }, [load]);

  const after = (msg: string) => {
    setCreate(false);
    setPay(null);
    setVoidInv(null);
    setOk(msg);
    load();
  };

  return (
    <>
      <div className="row" style={{ marginBottom: 10 }}>
        <h1 style={{ fontSize: 20, margin: 0 }}>광고비 (제휴 상점)</h1>
        <button className="mini pri" onClick={() => setCreate(true)}>+ 광고비 청구 등록</button>
      </div>
      <p className="fine" style={{ marginTop: 0 }}>제휴 상점별 월 정액 광고비입니다. 부가세는 등록 시점 세율로 별도 계산됩니다. 상점·월마다 취소되지 않은 청구는 하나만 둘 수 있습니다.</p>
      <div className="filters">
        <label>월<input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
        <label>
          제휴 상점
          <select value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
            <option value="">전체</option>
            {partners.map((p) => <option key={p.id} value={p.id}>{partnerLabel(p)}</option>)}
          </select>
        </label>
        <label>
          상태
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">전체</option>
            {Object.entries(INVOICE_STATUS_KO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        {(month || partnerId || status) && <button className="mini" type="button" onClick={() => { setMonth(""); setPartnerId(""); setStatus(""); }}>초기화</button>}
      </div>
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      <ErrorBox error={err} />
      {res && (
        <div className="cards" style={{ marginBottom: 12 }}>
          <div className="card"><span className="fine">청구 합계 (공급가액)</span><b className="cm-num">{won(res.totals.amount)}</b><span className="fine">부가세 {won(res.totals.vat)} 별도 · 취소 제외</span></div>
          <div className="card"><span className="fine">입금 완료</span><b className="cm-num">{won(res.totals.paidAmount)}</b></div>
          <div className="card"><span className="fine">입금 대기</span><b className="cm-num">{won(res.totals.issuedAmount)}</b></div>
        </div>
      )}
      {!res ? (
        !err && <p className="fine" role="status">불러오는 중…</p>
      ) : res.items.length === 0 ? (
        <div className="empty">등록된 광고비가 없습니다.</div>
      ) : (
        <div className="tblwrap">
          <table className="tbl">
            <thead>
              <tr><th scope="col">월</th><th scope="col">제휴 상점</th><th scope="col">공급가액</th><th scope="col">부가세</th><th scope="col">합계</th><th scope="col">상태</th><th scope="col">메모</th><th scope="col">처리</th></tr>
            </thead>
            <tbody>
              {res.items.map((i) => (
                <tr key={i.id}>
                  <td className="nw">{i.month}</td>
                  <td>{i.partnerName}</td>
                  <td className="money nw">{won(i.amount)}</td>
                  <td className="money nw">{won(i.vatAmount)}</td>
                  <td className="money nw"><b>{won(i.total)}</b></td>
                  <td className="nw">
                    <span className={`bd ${INVOICE_STATUS_BD[i.status] ?? ""}`}>{INVOICE_STATUS_KO[i.status] ?? i.status}</span>
                    {i.paidAt && <div className="fine">{fmtDateTime(i.paidAt)} · {PAY_METHOD_KO[i.paymentMethod ?? ""] ?? i.paymentMethod}</div>}
                    {i.status === "VOID" && "voidReason" in i && i.voidReason && <div className="fine">사유: {i.voidReason}</div>}
                  </td>
                  <td className="fine">{i.memo}</td>
                  <td className="nw">
                    {i.status === "ISSUED" ? (
                      <div className="acts-row">
                        <button className="mini pri sm" onClick={() => setPay(i)}>입금 확인</button>
                        <button className="mini sm" onClick={() => setVoidInv(i)}>취소</button>
                      </div>
                    ) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <OrderDialog open={create} title="광고비 청구 등록" onClose={() => setCreate(false)}>
        <CreateForm partners={partners} onDone={() => after("광고비를 등록했습니다.")} />
      </OrderDialog>
      <OrderDialog open={pay !== null} title="광고비 입금 확인" onClose={() => setPay(null)}>
        {pay && <PayForm i={pay} onDone={() => after("입금을 기록했습니다.")} />}
      </OrderDialog>
      <OrderDialog open={voidInv !== null} title="광고비 청구 취소" onClose={() => setVoidInv(null)}>
        {voidInv && <VoidForm i={voidInv} onDone={() => after("청구를 취소했습니다.")} />}
      </OrderDialog>
    </>
  );
}

function CreateForm({ partners, onDone }: { partners: Partner[]; onDone: () => void }) {
  const [partnerId, setPartnerId] = useState("");
  const [month, setMonth] = useState(kstMonth());
  const [amount, setAmount] = useState("");
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const amt = parseWon(amount);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api("/api/admin/partner-invoices", { method: "POST", json: { partnerId, month, amount: amt, ...(memo.trim() ? { memo: memo.trim() } : {}) } });
      onDone();
    } catch (e2) {
      setErr(e2);
      setBusy(false);
    }
  }
  return (
    <form className="f" onSubmit={submit}>
      <label>
        제휴 상점 *
        <select value={partnerId} onChange={(e) => setPartnerId(e.target.value)} required>
          <option value="">선택하세요</option>
          {partners.map((p) => <option key={p.id} value={p.id}>{partnerLabel(p)}</option>)}
        </select>
      </label>
      <label>광고 월 *<input type="month" value={month} onChange={(e) => setMonth(e.target.value)} required /></label>
      <label>
        광고비 (공급가액, 원) *
        <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        <span className="fine">부가세는 별도로 계산해 더합니다.</span>
      </label>
      <label>메모 (선택)<input value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={500} /></label>
      <ErrorBox error={err} />
      <button className="mini pri" type="submit" disabled={busy || !partnerId || !month || amt === null}>{busy ? "등록 중…" : "등록"}</button>
    </form>
  );
}

function PayForm({ i, onDone }: { i: Invoice; onDone: () => void }) {
  const [paidAt, setPaidAt] = useState(() => kstLocalInput());
  const [method, setMethod] = useState<string>("TRANSFER");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api(`/api/admin/partner-invoices/${i.id}/pay`, { method: "POST", json: { paidAt: kstLocalToIso(paidAt), method, ...(reference.trim() ? { reference: reference.trim() } : {}) } });
      onDone();
    } catch (e2) {
      setErr(e2);
      setBusy(false);
    }
  }
  return (
    <form className="f" onSubmit={submit}>
      <p style={{ margin: 0 }}>{i.partnerName} · {i.month} · <b>{won(i.total)}</b> (부가세 포함)</p>
      <label>입금 시각 (한국 시간) *<input type="datetime-local" value={paidAt} max={kstLocalInput()} onChange={(e) => setPaidAt(e.target.value)} required /></label>
      <label>
        방법 *
        <select value={method} onChange={(e) => setMethod(e.target.value)}>{PAY_METHODS.map((m) => <option key={m} value={m}>{PAY_METHOD_KO[m]}</option>)}</select>
      </label>
      <label>참조 (선택)<input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={200} /></label>
      <ErrorBox error={err} />
      <button className="mini pri" type="submit" disabled={busy}>{busy ? "처리 중…" : "입금 완료로 기록"}</button>
    </form>
  );
}

function VoidForm({ i, onDone }: { i: Invoice; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api(`/api/admin/partner-invoices/${i.id}/void`, { method: "POST", json: { reason: reason.trim() } });
      onDone();
    } catch (e2) {
      setErr(e2);
      setBusy(false);
    }
  }
  return (
    <form className="f" onSubmit={submit}>
      <p style={{ margin: 0 }}>{i.partnerName} · {i.month} · {won(i.total)}</p>
      <label>취소 사유 *<input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required /></label>
      <ErrorBox error={err} />
      <button className="mini acc" type="submit" disabled={busy || !reason.trim()}>{busy ? "처리 중…" : "청구 취소"}</button>
    </form>
  );
}
