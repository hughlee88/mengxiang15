"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { computeAdminStats } from "@/server/stats/admin";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { INQ_KIND_KO } from "./labels";
import { kstMonth, won } from "./OrderLabels";

type Stats = Awaited<ReturnType<typeof computeAdminStats>>;
type Bucket = Stats["buckets"][number];
type Gran = "month" | "year";

const n = (v: number) => v.toLocaleString("ko-KR");

/** month mode: the chosen month; year mode: Jan … Dec (capped at the current KST month), bucketed per month */
function rangeOf(g: Gran, month: string, year: string) {
  if (g === "month") return { from: month, to: month };
  const cur = kstMonth();
  const to = `${year}-12`;
  return { from: `${year}-01`, to: to > cur ? cur : to };
}

/**
 * 통계 (HANDOFF 2.10) — GET /api/admin/stats (ADMIN, flag `stats`; KST months): site visitors (page_views), QR scans,
 * inquiries, consulted, confirmed contracts by contract date with amounts, per store and per listing (top 50 by inquiries).
 */
export function StatsView() {
  const [g, setG] = useState<Gran>("month");
  const [month, setMonth] = useState(kstMonth());
  const [year, setYear] = useState(kstMonth().slice(0, 4));
  const [data, setData] = useState<Stats | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const r = rangeOf(g, month, year);

  useEffect(() => {
    let live = true;
    const h = setTimeout(async () => {
      setBusy(true);
      try {
        const s = await api<Stats>(`/api/admin/stats?granularity=month&from=${r.from}&to=${r.to}&n=50`);
        if (!live) return;
        setData(s);
        setErr(null);
      } catch (e) {
        if (live) setErr(e);
      } finally {
        if (live) setBusy(false);
      }
    }, 0);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [r.from, r.to]);

  const t = data?.totals;
  const kinds = t ? Object.entries(t.inquiries.byKind).sort(([, a], [, b]) => b - a) : [];

  return (
    <>
      <h1 style={{ fontSize: 20, margin: "0 0 6px" }}>통계</h1>
      <div className="filters">
        <div className="chips2" role="group" aria-label="단위" style={{ margin: 0 }}>
          <button type="button" className="pill" aria-pressed={g === "month"} onClick={() => setG("month")}>월간</button>
          <button type="button" className="pill" aria-pressed={g === "year"} onClick={() => setG("year")}>연간</button>
        </div>
        {g === "month" ? (
          <label>월<input type="month" value={month} max={kstMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} /></label>
        ) : (
          <label>연도<input type="number" min={2026} max={Number(kstMonth().slice(0, 4))} value={year} onChange={(e) => /^\d{4}$/.test(e.target.value) && setYear(e.target.value)} /></label>
        )}
      </div>
      <p className="fine" style={{ marginTop: 0 }} aria-live="polite">{r.from} ~ {r.to} (한국 시간, 월 단위){busy ? " · 불러오는 중…" : ""}</p>
      <ErrorBox error={err} />
      {data && t && (
        <>
          <div className="cards">
            <div className="card"><span className="fine">사이트 방문자</span><b className="cm-num">{n(t.visitors)}</b><span className="fine">페이지 조회 {n(t.pageViews)}회</span></div>
            <div className="card"><span className="fine">QR 스캔</span><b className="cm-num">{n(t.qrScans)}</b><span className="fine">매장별 스캔 방문자는 아래 표</span></div>
            <div className="card"><span className="fine">문의</span><b className="cm-num">{n(t.inquiries.total)}</b><span className="fine">상담 진행 {n(t.consulted)}</span></div>
            <div className="card"><span className="fine">계약 (운영자 확인)</span><b className="cm-num">{n(t.contracts)}</b><span className="fine">계약일 기준</span></div>
            <div className="card"><span className="fine">매매가 합계</span><b className="cm-num" style={{ fontSize: 20 }}>{won(t.contractAmounts.salePrice)}</b><span className="fine">매매 계약</span></div>
            <div className="card"><span className="fine">보증금 합계</span><b className="cm-num" style={{ fontSize: 20 }}>{won(t.contractAmounts.deposit)}</b><span className="fine">임대 계약 (전세 포함)</span></div>
            <div className="card"><span className="fine">월세 합계</span><b className="cm-num" style={{ fontSize: 20 }}>{won(t.contractAmounts.monthlyRent)}</b><span className="fine">계약별 월 임대료의 합</span></div>
            <div className="card"><span className="fine">연세 합계</span><b className="cm-num" style={{ fontSize: 20 }}>{won(t.contractAmounts.annualRent)}</b><span className="fine">계약별 연 임대료의 합</span></div>
            <div className="card"><span className="fine">중개보수 합계</span><b className="cm-num" style={{ fontSize: 20 }}>{won(t.contractAmounts.brokerageFee)}</b><span className="fine">부가세 제외</span></div>
            <div className="card"><span className="fine">쇼핑 결제 (플랫폼 수납)</span><b className="cm-num" style={{ fontSize: 20 }}>{won(t.commerce.paidAmount)}</b><span className="fine">주문 {n(t.commerce.orders)} · 환불 {won(t.commerce.refunds)} (결제일 기준, 12월 9일 이전 여행 주문 포함)</span></div>
            <div className="card"><span className="fine">여행 예약 (여행사 수납)</span><b className="cm-num" style={{ fontSize: 20 }}>{won(t.travelBookings.amount)}</b><span className="fine">예약 {n(t.travelBookings.count)} · 환불 {won(t.travelBookings.refunds)} (여행사 입금일 기준)</span></div>
          </div>
          {kinds.length > 0 && <p className="fine">문의 종류: {kinds.map(([k, v]) => `${INQ_KIND_KO[k] ?? k} ${v}`).join(" · ")}</p>}

          {g === "year" && <MonthTable buckets={data.buckets} />}
          <StoreTable rows={data.byStore} />
          <ListingTable rows={data.byListing} />
          <p className="note">
            방문자는 고객 화면 방문 기록(page_views, 봇 제외)의 서로 다른 방문자 수입니다. 계약은 운영자가 확인한 계약을 계약일 기준으로, 매물별 표는 문의가 많은 순서로 최대 50건을 보여 줍니다. 매장별 방문자는 그 매장 QR을 스캔한 서로 다른 방문자 수입니다.
          </p>
        </>
      )}
    </>
  );
}

/** CSS-only bar: width = value / max */
function Bar({ v, max, label }: { v: number; max: number; label: string }) {
  const pct = max > 0 ? Math.round((v / max) * 100) : 0;
  return (
    <td className="sbarw" aria-hidden={v === 0 ? true : undefined}>
      {v > 0 && <span className="sbar" style={{ width: `${pct}%` }} role="img" aria-label={`${label} ${v}`} />}
    </td>
  );
}

function Section({ title, empty, children }: { title: string; empty: boolean; children: ReactNode }) {
  return (
    <section className="asec" style={{ marginTop: 12 }} aria-label={`${title} 통계`}>
      <h2>{title}</h2>
      {empty ? <p className="fine">기록이 없습니다.</p> : <div className="tblwrap"><table className="tbl">{children}</table></div>}
    </section>
  );
}

function MonthTable({ buckets }: { buckets: Bucket[] }) {
  const max = Math.max(0, ...buckets.map((b) => b.visitors));
  return (
    <Section title="월별" empty={buckets.length === 0}>
      <thead>
        <tr>
          <th scope="col">월</th><th scope="col">방문자</th><th scope="col">방문자 추이</th><th scope="col">QR 스캔</th><th scope="col">문의</th><th scope="col">상담 진행</th><th scope="col">계약</th>
          <th scope="col">보증금</th><th scope="col">월세(월)</th><th scope="col">연세(년)</th><th scope="col">매매가</th><th scope="col">중개보수</th><th scope="col">쇼핑 결제</th><th scope="col">여행 예약</th>
        </tr>
      </thead>
      <tbody>
        {buckets.map((b) => (
          <tr key={b.key}>
            <td className="nw">{b.key}</td><td>{n(b.visitors)}</td><Bar v={b.visitors} max={max} label="방문자" /><td>{n(b.qrScans)}</td>
            <td>{n(b.inquiries.total)}</td><td>{n(b.consulted)}</td><td>{n(b.contracts)}</td>
            <td className="money nw">{won(b.contractAmounts.deposit)}</td><td className="money nw">{won(b.contractAmounts.monthlyRent)}</td>
            <td className="money nw">{won(b.contractAmounts.annualRent)}</td>
            <td className="money nw">{won(b.contractAmounts.salePrice)}</td><td className="money nw">{won(b.contractAmounts.brokerageFee)}</td>
            <td className="money nw">{won(b.commerce.paidAmount)}</td><td className="money nw">{won(b.travelBookings.amount)}</td>
          </tr>
        ))}
      </tbody>
    </Section>
  );
}

function StoreTable({ rows }: { rows: Stats["byStore"] }) {
  const max = Math.max(0, ...rows.map((s) => s.inquiries));
  return (
    <Section title="매장별" empty={rows.length === 0}>
      <thead>
        <tr>
          <th scope="col">매장</th><th scope="col">QR 스캔 · 방문자</th><th scope="col">문의</th><th scope="col">문의 비율</th><th scope="col">상담 진행</th><th scope="col">계약</th><th scope="col">중개보수</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((s) => (
          <tr key={s.storeId ?? "none"}>
            <td>{s.storeId ? `${s.code} ${s.name}` : "귀속 없음"}</td>
            <td className="nw">{s.storeId ? `${n(s.scans)} · ${n(s.visitors)}` : "—"}</td>
            <td>{n(s.inquiries)}</td><Bar v={s.inquiries} max={max} label="문의" /><td>{n(s.consulted)}</td><td>{n(s.contracts)}</td>
            <td className="money nw">{won(s.brokerageFee)}</td>
          </tr>
        ))}
      </tbody>
    </Section>
  );
}

function ListingTable({ rows }: { rows: Stats["byListing"] }) {
  const max = Math.max(0, ...rows.map((l) => l.inquiries));
  return (
    <Section title="매물별" empty={rows.length === 0}>
      <thead>
        <tr>
          <th scope="col">물건 번호</th><th scope="col">조회</th><th scope="col">문의</th><th scope="col">문의 비율</th><th scope="col">계약</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((l) => (
          <tr key={l.listingId}>
            <td>{l.title ? `${l.listingNo} ${l.title}` : l.listingNo}</td>
            <td>{n(l.views)}</td><td>{n(l.inquiries)}</td><Bar v={l.inquiries} max={max} label="문의" /><td>{n(l.contracts)}</td>
          </tr>
        ))}
      </tbody>
    </Section>
  );
}
