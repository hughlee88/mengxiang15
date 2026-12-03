"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { fmtKst } from "./SettlementCommon";

interface Flag { key: string; title: string; on: string; off: string; enabled: boolean; updatedAt: string | null }

/** 설정 > 기능 켜기/끄기 (ADMIN): feature flags with plain Korean explanations. Changes are audited server-side. */
export function FeatureFlagsPanel() {
  const [items, setItems] = useState<Flag[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await api<{ items: Flag[] }>("/api/admin/feature-flags")).items);
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
  }, [load]);

  async function toggle(f: Flag) {
    const next = !f.enabled;
    if (!window.confirm(`'${f.title}' 기능을 ${next ? "켤까요" : "끌까요"}?\n\n${next ? f.on : f.off}`)) return;
    setBusy(f.key);
    setOk(null);
    try {
      await api(`/api/admin/feature-flags/${encodeURIComponent(f.key)}`, { method: "PATCH", json: { enabled: next } });
      setOk(`'${f.title}' 기능을 ${next ? "켰습니다" : "껐습니다"}.`);
      setErr(null);
      await load();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="asec" aria-labelledby="s-flags">
      <h2 id="s-flags">기능 켜기/끄기</h2>
      <p className="fine" style={{ marginTop: 0 }}>출시 직후 문제가 생기면 해당 기능만 잠시 끌 수 있습니다. 켜고 끈 기록은 누가 언제 바꿨는지 함께 남습니다.</p>
      <ErrorBox error={err} />
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      {!items && !err && <div className="empty" role="status">불러오는 중…</div>}
      {items && (
        <div className="tblwrap">
          <table className="tbl">
            <caption className="sr-only">기능별 켜짐/꺼짐 상태</caption>
            <thead>
              <tr><th scope="col">기능</th><th scope="col">상태</th><th scope="col">켜면 / 끄면</th><th scope="col">바꾸기</th></tr>
            </thead>
            <tbody>
              {items.map((f) => (
                <tr key={f.key}>
                  <td><b>{f.title}</b><div className="fine">{f.key}</div></td>
                  <td>
                    <span className={`bd ${f.enabled ? "approved" : ""}`}>{f.enabled ? "켜짐" : "꺼짐"}</span>
                    {f.updatedAt && <div className="fine">{fmtKst(f.updatedAt)}</div>}
                  </td>
                  <td>
                    <div><b>켜면</b> {f.on}</div>
                    <div className="fine"><b>끄면</b> {f.off}</div>
                  </td>
                  <td>
                    <button className={`mini ${f.enabled ? "" : "pri"}`} disabled={busy !== null} onClick={() => toggle(f)} aria-label={`${f.title} ${f.enabled ? "끄기" : "켜기"}`}>
                      {busy === f.key ? "바꾸는 중…" : f.enabled ? "끄기" : "켜기"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
