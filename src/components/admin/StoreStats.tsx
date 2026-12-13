"use client";

import { useEffect, useState } from "react";
import { formatWon } from "@/lib/money";
import type { StoreStatsFull } from "@/server/rbac/serializers";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";

type Mode = "this" | "last" | "custom";
export interface Period { from: string; to: string }

const kstToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

function lastMonth(today: string): Period {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7)); // 1-12 (this month)
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const days = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  const mm = String(pm).padStart(2, "0");
  return { from: `${py}-${mm}-01`, to: `${py}-${mm}-${String(days).padStart(2, "0")}` };
}

export function periodFor(mode: Exclude<Mode, "custom">): Period {
  const t = kstToday();
  return mode === "this" ? { from: t.slice(0, 8) + "01", to: t } : lastMonth(t);
}

/** 이번 달 / 지난달 / 직접 지정 (KST calendar dates, inclusive) */
export function PeriodPicker({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  const [mode, setMode] = useState<Mode>("this");
  const [from, setFrom] = useState(value.from);
  const [to, setTo] = useState(value.to);
  return (
    <div className="filters" role="group" aria-label="기간">
      <div className="chips2" style={{ margin: 0 }}>
        {(["this", "last", "custom"] as const).map((m) => (
          <button
            key={m}
            type="button"
            className="pill"
            aria-pressed={mode === m}
            onClick={() => {
              setMode(m);
              if (m !== "custom") onChange(periodFor(m));
            }}
          >
            {m === "this" ? "이번 달" : m === "last" ? "지난달" : "직접 지정"}
          </button>
        ))}
      </div>
      {mode === "custom" && (
        <form
          className="acts-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (from && to && from <= to) onChange({ from, to });
          }}
        >
          <label>
            시작일
            <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} required />
          </label>
          <label>
            종료일
            <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} required />
          </label>
          <button className="mini pri" type="submit" style={{ alignSelf: "end" }} disabled={!from || !to || from > to}>조회</button>
        </form>
      )}
    </div>
  );
}

const COMMERCE_KO: Record<string, string> = { luxury: "명품", living: "생활용품", beauty: "화장품·건강보조식품", special: "SPECIAL OFFER", travel: "여행 상품" };

/** number cards; `commerce` (ADMIN only) is rendered only when the response carries it */
export function StatsCards({ s }: { s: StoreStatsFull }) {
  const cards: [string, number, string][] = [
    ["QR 스캔", s.scans, "스캔일 기준 · 같은 손님의 짧은 시간 내 반복 스캔은 1번으로 셉니다"],
    ["방문자", s.visitors, "스캔일 기준 · 스캔한 서로 다른 손님(브라우저) 수"],
    ["문의", s.inquiries, "문의 접수일 기준 · 이 매장으로 귀속된 임대·부동산·상담 문의"],
    ["상담 진행", s.consulted, "상담 진행 표시일 기준"],
    ["계약", s.contracts, "계약 확인일 기준 · 운영자가 확인한 계약"],
  ];
  const commerce = s.commerce;
  return (
    <>
      <div className="cards">
        {cards.map(([label, n, hint]) => (
          <div className="card" key={label}>
            <span className="fine">{label}</span>
            <b>{n.toLocaleString("ko-KR")}</b>
            <span className="fine">{hint}</span>
          </div>
        ))}
      </div>
      <p className="note" style={{ margin: "10px 0 0" }}>
        {s.shares
          ? `인센티브 (광고료 입금 확인월 기준 · 입금 전 건은 계약일): 예상 ${formatWon(s.shares.estimated)} · 확정 ${formatWon(s.shares.confirmed)} · 지급 완료 ${formatWon(s.shares.paid)}`
          : "정산 금액은 정산 기능 오픈 후 표시됩니다."}
      </p>
      {commerce && (
        <>
          <h3>쇼핑·여행 판매 (이 매장 경유 고객 · 운영자 전용)</h3>
          <p className="fine" style={{ marginTop: 0 }}>매장 화면에는 보이지 않습니다. 결제 확인 기준, 환불 차감.</p>
          <div className="tblwrap">
            <table className="tbl">
              <thead>
                <tr><th scope="col">항목</th><th scope="col">건수</th><th scope="col">판매 금액</th></tr>
              </thead>
              <tbody>
                {Object.entries(commerce).map(([k, v]) => (
                  <tr key={k}><td>{COMMERCE_KO[k] ?? k}</td><td>{v.count}</td><td className="money">{formatWon(v.amount)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

/** period picker + numbers from `url?from&to` (`period` given: the page's shared picker is used instead) */
export function StatsPanel({ url, period }: { url: string; period?: Period }) {
  const [own, setP] = useState<Period>(() => periodFor("this"));
  const p = period ?? own;
  const [s, setS] = useState<StoreStatsFull | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    api<StoreStatsFull>(`${url}?from=${p.from}&to=${p.to}`).then(
      (d) => {
        if (!live) return;
        setS(d);
        setErr(null);
      },
      (e) => live && setErr(e),
    );
    return () => {
      live = false;
    };
  }, [url, p]);
  return (
    <>
      {!period && <PeriodPicker value={p} onChange={setP} />}
      {!period && <p className="fine" style={{ margin: "0 0 8px" }}>{p.from} ~ {p.to}</p>}
      <ErrorBox error={err} />
      {s ? <StatsCards s={s} /> : !err && <p className="fine" role="status">불러오는 중…</p>}
    </>
  );
}
