"use client";

import { useCallback, useEffect, useState } from "react";
import type { getOwnPartnerInfo } from "@/server/partner-changes";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { fmtKst } from "./SettlementCommon";

type Info = Awaited<ReturnType<typeof getOwnPartnerInfo>>;
type Req = NonNullable<Info["pending"]>;

const STATUS_KO: Record<string, string> = { PENDING: "변경 대기 중", APPROVED: "승인·반영됨", REJECTED: "반려됨", CANCELLED: "요청 취소함" };

/**
 * 내 정보 (STORE / BROKER / AGENCY / SELLER): own business info + payout account (account number masked). Changes are
 * sent as a request; nothing changes until the operator approves (server: src/server/partner-changes.ts).
 */
export function MyPartnerInfo() {
  const [d, setD] = useState<Info | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);
  const load = useCallback(() => api<Info>("/api/partner-info").then(setD, setErr), []);
  useEffect(() => {
    load();
  }, [load]);

  async function cancel() {
    if (!window.confirm("대기 중인 변경 요청을 취소할까요?")) return;
    setErr(null);
    setOk(null);
    try {
      setD(await api<Info>("/api/partner-info", { method: "DELETE" }));
      setOk("변경 요청을 취소했습니다.");
    } catch (e) {
      setErr(e);
    }
  }

  if (!d) return err ? <ErrorBox error={err} /> : <p className="fine" role="status">불러오는 중…</p>;
  return (
    <>
      <h1 style={{ fontSize: 20, margin: "0 0 10px" }}>내 정보</h1>
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      <ErrorBox error={err} />
      <section className="asec" aria-labelledby="mi-cur">
        <h2 id="mi-cur">{d.kindLabel} · {d.title}</h2>
        <dl className="kv">
          {d.fields.map((f) => (
            <FieldRow key={f.key} label={f.label} value={f.value} account={f.account} />
          ))}
        </dl>
        <p className="fine">사업자·계좌 정보를 바꾸려면 아래에서 변경을 요청하세요. 운영자가 확인하고 승인하면 반영됩니다. 계좌번호는 끝 4자리만 보입니다.</p>
      </section>
      {d.pending && (
        <section className="asec" aria-labelledby="mi-pend">
          <h2 id="mi-pend"><span className="bd pending">변경 대기 중</span> 운영자 승인을 기다리고 있습니다</h2>
          <ChangeTable r={d.pending} showBefore />
          <p className="fine">요청 {fmtKst(d.pending.updatedAt)} · 승인되기 전까지 지금 정보가 그대로 쓰입니다.</p>
          <button type="button" className="mini" onClick={cancel}>요청 취소</button>
        </section>
      )}
      {!d.pending && d.last && d.last.status !== "CANCELLED" && (
        <section className="asec" aria-labelledby="mi-last">
          <h2 id="mi-last"><span className={`bd ${d.last.status === "REJECTED" ? "miss" : "approved"}`}>{STATUS_KO[d.last.status]}</span> 지난 변경 요청</h2>
          {d.last.status === "REJECTED" && <p role="note"><b>반려 사유:</b> {d.last.reason}</p>}
          <ChangeTable r={d.last} />
          <p className="fine">처리 {fmtKst(d.last.decidedAt)}</p>
        </section>
      )}
      <RequestForm key={`${d.pending?.updatedAt ?? ""}|${d.last?.updatedAt ?? ""}|${d.fields.map((f) => f.value).join("|")}`} info={d} onSaved={(x) => { setD(x); setOk("변경을 요청했습니다. 운영자가 승인하면 반영됩니다."); }} />
    </>
  );
}

function FieldRow({ label, value, account }: { label: string; value: string; account: boolean }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value ? (account ? <span translate="no">{value}</span> : value) : "—"}</dd>
    </>
  );
}

function ChangeTable({ r, showBefore = false }: { r: Req; showBefore?: boolean }) {
  return (
    <div className="tblwrap">
      <table className="tbl">
        <thead>
          <tr><th scope="col">항목</th>{showBefore && <th scope="col">지금</th>}<th scope="col">요청한 값</th></tr>
        </thead>
        <tbody>
          {r.changes.map((c) => (
            <tr key={c.key}>
              <th scope="row">{c.label}</th>
              {showBefore && <td translate={c.account ? "no" : undefined}>{c.before || "—"}</td>}
              <td translate={c.account ? "no" : undefined}>{c.after || "(비움)"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RequestForm({ info, onSaved }: { info: Info; onSaved: (d: Info) => void }) {
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries(info.fields.map((f) => [f.key, f.account ? "" : f.value])));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const changes = Object.fromEntries(
    info.fields.filter((f) => (f.account ? v[f.key]!.trim() !== "" : v[f.key] !== f.value)).map((f) => [f.key, v[f.key]!]),
  );
  const n = Object.keys(changes).length;
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      onSaved(await api<Info>("/api/partner-info", { method: "PUT", json: { changes } }));
    } catch (e2) {
      setErr(e2);
    }
    setBusy(false);
  }
  return (
    <section className="asec" aria-labelledby="mi-form">
      <h2 id="mi-form">변경 요청</h2>
      {info.pending && <p className="fine">새로 요청하면 대기 중인 요청을 이 내용으로 바꿉니다.</p>}
      <form className="f" onSubmit={submit}>
        {info.fields.map((f) => (
          <label key={f.key}>
            {f.label}
            <input
              value={v[f.key]}
              maxLength={f.key === "addr" ? 200 : 80}
              inputMode={f.account || f.key === "bizRegNo" ? "numeric" : f.key === "phone" || f.key === "tel" ? "tel" : undefined}
              placeholder={f.account ? `바꿀 때만 입력 (지금 ${f.value || "미등록"})` : undefined}
              autoComplete="off"
              onChange={(e) => setV((s) => ({ ...s, [f.key]: e.target.value }))}
            />
          </label>
        ))}
        <ErrorBox error={err} />
        <p className="fine" role="status">{n ? `바꿀 항목 ${n}개` : "바꿀 항목을 고치세요."}</p>
        <button className="mini pri" type="submit" disabled={busy || !n}>{busy ? "보내는 중…" : "변경 요청 보내기"}</button>
      </form>
    </section>
  );
}
