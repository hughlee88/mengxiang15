"use client";

import { useCallback, useEffect, useState } from "react";
import type { listChangeRequests } from "@/server/partner-changes";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { ROLE_KO } from "./labels";
import { fmtKst } from "./SettlementCommon";

type List = Awaited<ReturnType<typeof listChangeRequests>>;
type Item = List["items"][number];

const STATUS_KO: Record<string, string> = { PENDING: "대기", APPROVED: "승인", REJECTED: "반려", CANCELLED: "요청자 취소" };
const STATUS_BD: Record<string, string> = { PENDING: "pending", APPROVED: "approved", REJECTED: "miss", CANCELLED: "draft" };

/**
 * 거래처 변경 요청 (ADMIN): partners' own business info / payout account change requests. Before → after per field
 * (account numbers masked; '전체 번호 보기' is PII-logged). Approve applies the change; reject needs a reason.
 */
export function PartnerChangesAdmin() {
  const [tab, setTab] = useState<"PENDING" | "DONE">("PENDING");
  const [d, setD] = useState<List | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);
  const load = useCallback(() => api<List>(`/api/admin/partner-changes?status=${tab}`).then((x) => { setD(x); setErr(null); }, setErr), [tab]);
  useEffect(() => {
    load();
  }, [load]);
  const pick = (t: "PENDING" | "DONE") => {
    if (t === tab) return;
    setD(null);
    setOk(null);
    setTab(t);
  };
  return (
    <>
      <h1 style={{ fontSize: 20, margin: "0 0 10px" }}>거래처 변경 요청</h1>
      <p className="fine" style={{ marginTop: 0 }}>
        QR 매장·중개사무소·여행사·직접 판매자가 &lsquo;내 정보&rsquo;에서 요청한 사업자·계좌 정보 변경입니다. 승인하면 바로 반영되고, 반려하면 사유가 요청자에게 보입니다.
      </p>
      <div className="row" role="group" aria-label="보기">
        <button type="button" className="pill" aria-pressed={tab === "PENDING"} onClick={() => pick("PENDING")}>승인 대기</button>
        <button type="button" className="pill" aria-pressed={tab === "DONE"} onClick={() => pick("DONE")}>처리 내역</button>
      </div>
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      <ErrorBox error={err} />
      {!d ? (
        !err && <p className="fine" role="status">불러오는 중…</p>
      ) : !d.items.length ? (
        <p className="empty">{tab === "PENDING" ? "승인을 기다리는 변경 요청이 없습니다." : "처리한 변경 요청이 없습니다."}</p>
      ) : tab === "PENDING" ? (
        d.items.map((it) => <PendingCard key={`${it.id}:${it.updatedAt}`} it={it} onDone={(m) => { setOk(m); load(); }} />)
      ) : (
        <DoneTable items={d.items} />
      )}
    </>
  );
}

function who(u: { name: string; role: string | null } | null) {
  if (!u) return "—";
  return `${u.name || "(이름 없음)"}${u.role ? ` (${ROLE_KO[u.role] ?? u.role})` : ""}`;
}

function PendingCard({ it, onDone }: { it: Item; onDone: (msg: string) => void }) {
  const [full, setFull] = useState<{ before: string | null; after: string | null } | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const label = `${it.targetTypeLabel} ${it.targetTitle}`;
  async function run(fn: () => Promise<unknown>, msg: string) {
    setErr(null);
    setBusy(true);
    try {
      await fn();
      onDone(msg);
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  }
  async function reveal() {
    setErr(null);
    try {
      setFull(await api<{ before: string | null; after: string | null }>(`/api/admin/partner-changes/${it.id}/reveal`, { method: "POST" }));
    } catch (e) {
      setErr(e);
    }
  }
  const approve = () => {
    if (!window.confirm(`${label}의 변경 요청을 승인하고 바로 반영할까요?`)) return;
    run(() => api(`/api/admin/partner-changes/${it.id}/approve`, { method: "POST" }), `${label}: 승인하고 반영했습니다.`);
  };
  const reject = (e: React.FormEvent) => {
    e.preventDefault();
    run(() => api(`/api/admin/partner-changes/${it.id}/reject`, { method: "POST", json: { reason } }), `${label}: 반려했습니다.`);
  };
  return (
    <section className="asec" aria-label={`${label} 변경 요청`}>
      <h2 style={{ marginTop: 0 }}>
        <span className="bd pending">대기</span> {it.targetTypeLabel} · {it.targetTitle}
      </h2>
      <p className="fine" style={{ marginTop: 0 }}>요청 {who(it.requestedBy)} · {fmtKst(it.updatedAt)}</p>
      <div className="tblwrap">
        <table className="tbl">
          <thead>
            <tr><th scope="col">항목</th><th scope="col">지금</th><th scope="col">요청한 값</th></tr>
          </thead>
          <tbody>
            {it.changes.map((c) => (
              <tr key={c.key}>
                <th scope="row">{c.label}</th>
                <td translate={c.account ? "no" : undefined}>{(c.account && full ? full.before : c.before) || "—"}</td>
                <td translate={c.account ? "no" : undefined}>{(c.account && full ? full.after : c.after) || "(비움)"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {it.hasAccountChange && (
        full === null
          ? <button type="button" className="mini sm" onClick={reveal} aria-label={`${label} 계좌 전체 번호 보기`}>계좌 전체 번호 보기</button>
          : <button type="button" className="mini sm" onClick={() => setFull(null)} aria-label={`${label} 계좌 번호 가리기`}>가리기</button>
      )}
      <ErrorBox error={err} />
      <div className="row" style={{ marginTop: 8 }}>
        <button type="button" className="mini pri" disabled={busy} onClick={approve}>승인·반영</button>
        {!rejecting && <button type="button" className="mini" disabled={busy} onClick={() => setRejecting(true)}>반려</button>}
      </div>
      {rejecting && (
        <form className="f" onSubmit={reject}>
          <label>
            반려 사유 (요청자에게 보입니다)
            <textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} required />
          </label>
          <div className="row">
            <button type="submit" className="mini pri" disabled={busy || !reason.trim()}>반려하기</button>
            <button type="button" className="mini" onClick={() => setRejecting(false)}>닫기</button>
          </div>
        </form>
      )}
    </section>
  );
}

function DoneTable({ items }: { items: Item[] }) {
  return (
    <div className="tblwrap">
      <table className="tbl">
        <thead>
          <tr><th scope="col">결과</th><th scope="col">거래처</th><th scope="col">요청한 값</th><th scope="col">요청</th><th scope="col">처리</th><th scope="col">반려 사유</th></tr>
        </thead>
        <tbody>
          {items.map((it) => (
            <tr key={it.id}>
              <td><span className={`bd ${STATUS_BD[it.status] ?? ""}`}>{STATUS_KO[it.status] ?? it.status}</span></td>
              <td>{it.targetTypeLabel} · {it.targetTitle}</td>
              <td>{it.changes.map((c) => <div key={c.key}>{c.label}: <span translate={c.account ? "no" : undefined}>{c.after || "(비움)"}</span></div>)}</td>
              <td className="nw">{who(it.requestedBy)}<br />{fmtKst(it.createdAt)}</td>
              <td className="nw">{who(it.decidedBy)}<br />{fmtKst(it.decidedAt)}</td>
              <td>{it.reason ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
