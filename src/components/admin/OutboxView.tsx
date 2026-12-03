"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { fmtDateTime } from "./labels";

type Driver = "dev" | "dev-refused" | "ncp" | "none";
interface Item {
  id: string;
  channel: "EMAIL" | "KAKAO";
  template: string;
  status: "PENDING" | "SENT" | "FAILED" | "SKIPPED";
  address: string;
  attempts: number;
  provider: string | null;
  error: string | null;
  createdAt: string;
  sentAt: string | null;
  subject: string | null;
  text: string | null;
}
interface Res {
  trialMode: boolean;
  drivers: Record<"EMAIL" | "KAKAO", Driver>;
  items: Item[];
  nextBefore: string | null;
}

const DRIVER_KO: Record<Driver, string> = {
  dev: "개발용 발송함 (실제 발송 없음)",
  "dev-refused": "dev — 운영에서 거부됨 (대기)",
  ncp: "네이버 클라우드 (연결 전 · 대기)",
  none: "발송 안 함 (대기)",
};
const STATUS_KO: Record<Item["status"], string> = { PENDING: "대기", SENT: "기록됨/발송", FAILED: "실패", SKIPPED: "건너뜀(주소 없음)" };
const CHANNEL_KO = { EMAIL: "이메일", KAKAO: "알림톡" } as const;

/** /admin/outbox — latest notifications with rendered text (ADMIN). */
export function OutboxView() {
  const [status, setStatus] = useState("");
  const [channel, setChannel] = useState("");
  const [res, setRes] = useState<Res | null>(null);
  const [more, setMore] = useState<Item[]>([]);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const fetchPage = useCallback(
    (before?: string) => {
      const p = new URLSearchParams({ take: "50" });
      if (status) p.set("status", status);
      if (channel) p.set("channel", channel);
      if (before) p.set("before", before);
      return api<Res>(`/api/admin/outbox?${p}`);
    },
    [status, channel],
  );

  // first page (state is only set in the promise callbacks)
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    fetchPage()
      .then((r) => {
        if (!live) return;
        setMore([]);
        setRes(r);
        setErr(null);
      })
      .catch((e) => live && setErr(e));
    return () => {
      live = false;
    };
  }, [fetchPage, tick]);

  async function loadMore(before: string) {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetchPage(before);
      setMore((m) => [...m, ...r.items]);
      setRes((prev) => (prev ? { ...prev, nextBefore: r.nextBefore } : r));
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  const items = [...(res?.items ?? []), ...more];
  return (
    <section>
      <h1 style={{ fontSize: 20 }}>알림 발송함</h1>
      <p className="fine" style={{ marginTop: 0 }}>
        최근 알림(이메일·알림톡)과 실제로 보낼 문구입니다. 받는 사람 주소를 보면 열람 기록이 남습니다.
        {res?.trialMode ? " 시험 운영 중: dev 발송함은 아무것도 실제로 보내지 않습니다." : ""}
      </p>
      {res && (
        <p className="fine">
          이메일: {DRIVER_KO[res.drivers.EMAIL]} · 알림톡: {DRIVER_KO[res.drivers.KAKAO]} · 발송은 백그라운드 작업이 몇십 초 간격으로 처리합니다.
        </p>
      )}
      <div className="filters">
        <label>
          상태
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">전체</option>
            {Object.entries(STATUS_KO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label>
          수단
          <select value={channel} onChange={(e) => setChannel(e.target.value)}>
            <option value="">전체</option>
            <option value="EMAIL">이메일</option>
            <option value="KAKAO">알림톡</option>
          </select>
        </label>
        <button className="mini" onClick={() => setTick((t) => t + 1)} disabled={busy}>새로 고침</button>
      </div>
      <ErrorBox error={err} />
      {res && !items.length && <div className="empty" role="status">알림이 없습니다.</div>}
      <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
        {items.map((n) => (
          <li key={n.id} className="card" style={{ marginBottom: 10 }}>
            <div className="fine">
              {fmtDateTime(n.createdAt)} · {CHANNEL_KO[n.channel]} · {n.template} · <b>{STATUS_KO[n.status]}</b>
              {n.attempts > 1 ? ` · 시도 ${n.attempts}회` : ""}
              {n.provider ? ` · ${n.provider}` : ""}
            </div>
            <div>받는 사람: {n.address || "(없음)"}</div>
            {n.subject && <div><b>{n.subject}</b></div>}
            <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: "6px 0 0", fontFamily: "inherit" }}>{n.text ?? "(알 수 없는 템플릿)"}</pre>
            {n.error && <div className="missing">{n.error}</div>}
          </li>
        ))}
      </ul>
      {res?.nextBefore && (
        <button className="mini" disabled={busy} onClick={() => void loadMore(res.nextBefore!)}>더 보기</button>
      )}
    </section>
  );
}
