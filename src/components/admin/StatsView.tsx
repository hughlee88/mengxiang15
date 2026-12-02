"use client";

import { useEffect, useMemo, useState } from "react";
import type { adminSettlementContracts } from "@/server/settlement/reports";
import type { StoreStatsFull } from "@/server/rbac/serializers";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { INQ_KIND_KO } from "./labels";
import { kstMonth, kstToday, monthEnd, won } from "./OrderLabels";

type Contracts = Awaited<ReturnType<typeof adminSettlementContracts>>;
type Contract = Contracts["items"][number];
interface InqItem {
  id: string;
  kind: string;
  createdAt: string;
  consultedAt: string | null;
  listing: { id: string; listingNo: string; title?: string | null } | null;
  store: { id: string; code: string; name: string } | null;
}
interface StoreOpt { id: string; code: string; name: string }

type Gran = "month" | "year";
interface Agg { inquiries: number; consulted: number; contracts: number; deposit: number; rent: number; sale: number; fee: number }
const zero = (): Agg => ({ inquiries: 0, consulted: 0, contracts: 0, deposit: 0, rent: 0, sale: 0, fee: 0 });
/** KST month of an ISO instant */
const kstMonthOf = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 7);

function rangeOf(g: Gran, month: string, year: string) {
  const today = kstToday();
  if (g === "month") {
    const to = monthEnd(month);
    return { from: `${month}-01`, to: to > today ? today : to };
  }
  const to = `${year}-12-31`;
  return { from: `${year}-01-01`, to: to > today ? today : to };
}

/** every page of GET /api/inquiries in the period (KST dates; take 200 per page) */
async function allInquiries(from: string, to: string) {
  const out: InqItem[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 50; i++) {
    const r: { items: InqItem[]; nextCursor: string | null } = await api(`/api/inquiries?from=${from}&to=${to}&take=200${cursor ? `&cursor=${cursor}` : ""}`);
    out.push(...r.items);
    cursor = r.nextCursor;
    if (!cursor) break;
  }
  return out;
}

async function storeVisitors(stores: StoreOpt[], from: string, to: string) {
  const out = new Map<string, { scans: number; visitors: number }>();
  const queue = [...stores];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let s = queue.shift(); s; s = queue.shift()) {
        try {
          const r = await api<StoreStatsFull>(`/api/admin/stores/${s.id}/stats?from=${from}&to=${to}`);
          out.set(s.id, { scans: r.scans, visitors: r.visitors });
        } catch {
          /* one store failing must not hide the rest */
        }
      }
    }),
  );
  return out;
}

/**
 * 통계 (HANDOFF 2.10) — computed in the browser from existing ADMIN endpoints (no dedicated stats API yet):
 * inquiries (/api/inquiries), confirmed contracts and amounts (/api/admin/settlement/contracts, contract date),
 * QR scans / visitors per store (/api/admin/stores/:id/stats). Site-wide visitors (page_views) need a backend API.
 */
export function StatsView() {
  const [g, setG] = useState<Gran>("month");
  const [month, setMonth] = useState(kstMonth());
  const [year, setYear] = useState(kstMonth().slice(0, 4));
  const [data, setData] = useState<{ inq: InqItem[]; contracts: Contract[]; stores: StoreOpt[]; visitors: Map<string, { scans: number; visitors: number }> } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const r = rangeOf(g, month, year);

  useEffect(() => {
    let live = true;
    const h = setTimeout(async () => {
      setBusy(true);
      try {
        const [inq, c, st] = await Promise.all([
          allInquiries(r.from, r.to),
          api<Contracts>(`/api/admin/settlement/contracts?from=${r.from}&to=${r.to}&dateField=contract`),
          api<{ items: StoreOpt[] }>("/api/admin/stores?take=200"),
        ]);
        const visitors = await storeVisitors(st.items, r.from, r.to);
        if (!live) return;
        setData({ inq, contracts: c.items, stores: st.items, visitors });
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

  const agg = useMemo(() => {
    if (!data) return null;
    const total = zero();
    const byMonth = new Map<string, Agg>();
    const byStore = new Map<string, Agg & { label: string }>();
    const byListing = new Map<string, Agg & { label: string }>();
    const byKind = new Map<string, number>();
    const get = <T extends Agg>(m: Map<string, T>, k: string, init: () => T) => {
      const x = m.get(k) ?? init();
      m.set(k, x);
      return x;
    };
    for (const i of data.inq) {
      const ms = [total, get(byMonth, kstMonthOf(i.createdAt), zero)];
      const sk = i.store ? i.store.id : "";
      ms.push(get(byStore, sk, () => ({ ...zero(), label: i.store ? `${i.store.code} ${i.store.name}` : "귀속 없음" })));
      if (i.listing) ms.push(get(byListing, i.listing.listingNo, () => ({ ...zero(), label: i.listing!.title ?? "" })));
      for (const a of ms) {
        a.inquiries += 1;
        if (i.consultedAt) a.consulted += 1;
      }
      byKind.set(i.kind, (byKind.get(i.kind) ?? 0) + 1);
    }
    for (const c of data.contracts) {
      const ms = [total, get(byMonth, (c.contractDate ?? "").slice(0, 7) || "—", zero)];
      ms.push(get(byStore, c.storeId ?? "", () => ({ ...zero(), label: c.storeName ?? "귀속 없음" })));
      if (c.listingNo) ms.push(get(byListing, c.listingNo, () => ({ ...zero(), label: "" })));
      for (const a of ms) {
        a.contracts += 1;
        a.deposit += c.deposit ?? 0;
        a.rent += c.monthlyRent ?? 0;
        a.sale += c.salePrice ?? 0;
        a.fee += c.totals.fee;
      }
    }
    for (const s of data.stores) get(byStore, s.id, () => ({ ...zero(), label: `${s.code} ${s.name}` }));
    return { total, byMonth, byStore, byListing, byKind };
  }, [data]);

  const qrVisitors = data ? [...data.visitors.values()].reduce((a, v) => ({ scans: a.scans + v.scans, visitors: a.visitors + v.visitors }), { scans: 0, visitors: 0 }) : null;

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
      <p className="fine" style={{ marginTop: 0 }} aria-live="polite">{r.from} ~ {r.to} (한국 시간){busy ? " · 불러오는 중…" : ""}</p>
      <ErrorBox error={err} />
      {agg && qrVisitors && (
        <>
          <div className="cards">
            <div className="card"><span className="fine">사이트 방문자</span><b className="cm-num">—</b><span className="fine">준비 중: 방문 기록(page_views) 집계 API가 아직 없습니다</span></div>
            <div className="card"><span className="fine">QR 스캔 · 스캔 방문자</span><b className="cm-num">{qrVisitors.scans.toLocaleString("ko-KR")}</b><span className="fine">서로 다른 방문자 {qrVisitors.visitors.toLocaleString("ko-KR")} (매장별 합)</span></div>
            <div className="card"><span className="fine">문의</span><b className="cm-num">{agg.total.inquiries.toLocaleString("ko-KR")}</b><span className="fine">상담 진행 {agg.total.consulted}</span></div>
            <div className="card"><span className="fine">계약 (운영자 확인)</span><b className="cm-num">{agg.total.contracts.toLocaleString("ko-KR")}</b><span className="fine">계약일 기준</span></div>
            <div className="card"><span className="fine">계약 금액</span><b className="cm-num" style={{ fontSize: 20 }}>{won(agg.total.deposit + agg.total.sale)}</b><span className="fine">보증금 {won(agg.total.deposit)} · 매매 {won(agg.total.sale)} · 월세 {won(agg.total.rent)}/월</span></div>
            <div className="card"><span className="fine">중개보수 합계</span><b className="cm-num" style={{ fontSize: 20 }}>{won(agg.total.fee)}</b></div>
          </div>
          {agg.byKind.size > 0 && (
            <p className="fine">문의 종류: {[...agg.byKind].map(([k, n]) => `${INQ_KIND_KO[k] ?? k} ${n}`).join(" · ")}</p>
          )}

          {g === "year" && <AggTable title="월별" first="월" rows={[...agg.byMonth].sort(([a], [b]) => a.localeCompare(b)).map(([k, a]) => [k, a])} />}
          <AggTable
            title="매장별"
            first="매장"
            rows={[...agg.byStore].sort(([, a], [, b]) => b.inquiries + b.contracts - (a.inquiries + a.contracts)).map(([k, a]) => [a.label, a, data!.visitors.get(k)])}
            withVisitors
          />
          <AggTable title="매물별" first="물건 번호" rows={[...agg.byListing].sort(([a], [b]) => a.localeCompare(b)).map(([k, a]) => [a.label ? `${k} ${a.label}` : k, a])} />
          <p className="note">
            이 화면은 기존 운영자 API(상담 목록 · 정산 계약 목록 · 매장 통계)를 브라우저에서 합산합니다. 사이트 전체 방문자(page_views)는 전용 통계 API가 생기면 표시됩니다.
          </p>
        </>
      )}
    </>
  );
}

function AggTable({ title, first, rows, withVisitors }: { title: string; first: string; rows: [string, Agg, { scans: number; visitors: number }?][]; withVisitors?: boolean }) {
  return (
    <section className="asec" style={{ marginTop: 12 }} aria-label={`${title} 통계`}>
      <h2>{title}</h2>
      {rows.length === 0 ? (
        <p className="fine">기록이 없습니다.</p>
      ) : (
        <div className="tblwrap">
          <table className="tbl">
            <thead>
              <tr>
                <th scope="col">{first}</th>
                {withVisitors && <th scope="col">QR 스캔 · 방문자</th>}
                <th scope="col">문의</th><th scope="col">상담 진행</th><th scope="col">계약</th><th scope="col">보증금</th><th scope="col">월세(월)</th><th scope="col">매매가</th><th scope="col">중개보수</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([k, a, v]) => (
                <tr key={k}>
                  <td>{k}</td>
                  {withVisitors && <td className="nw">{v ? `${v.scans} · ${v.visitors}` : "—"}</td>}
                  <td>{a.inquiries}</td><td>{a.consulted}</td><td>{a.contracts}</td>
                  <td className="money nw">{won(a.deposit)}</td><td className="money nw">{won(a.rent)}</td><td className="money nw">{won(a.sale)}</td><td className="money nw">{won(a.fee)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
