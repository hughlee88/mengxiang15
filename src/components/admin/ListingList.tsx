"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PROPERTY_TYPES, RENT_AREAS, type PropertyType, type RentArea } from "@/lib/listing-fields";
import { formatWon } from "@/lib/money";
import type { toStaffListingRow } from "@/server/listings/serialize";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { CONTRACT_CLOSE_CONFIRM, RELIST_CONFIRM, REVIEW_KO, SEC_KO, STATUS_KO } from "./labels";
import { useMe } from "./StaffShell";

type Row = ReturnType<typeof toStaffListingRow>;
/** rentCount / rentMax: platform-wide, ADMIN only (null for brokers) */
interface ListResp { items: Row[]; nextCursor: string | null; rentCount: number | null; rentMax: number | null; rentFull: boolean }

export function ListingList() {
  const me = useMe();
  const router = useRouter();
  const [status, setStatus] = useState("");
  const [sec, setSec] = useState("");
  /** "todo" = 번역 검수 대기 (zh-CN missing / not published / stale) */
  const [zh, setZh] = useState("");
  const [qText, setQText] = useState("");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [meta, setMeta] = useState<Omit<ListResp, "items"> | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const canCreate = me.permissions.includes("listing:create");
  /** 계약 완료(비공개) / 다시 공개 from the list (BROKER own office, ADMIN) */
  const canClose = me.permissions.includes("listing:close_contract");
  const [rowMsg, setRowMsg] = useState<string | null>(null);

  const load = useCallback(
    async (cursor?: string) => {
      setErr(null);
      const qs = new URLSearchParams();
      if (status) qs.set("status", status);
      if (sec) qs.set("sec", sec);
      if (zh) qs.set("zh", zh);
      if (q.trim()) qs.set("q", q.trim());
      if (cursor) qs.set("cursor", cursor);
      try {
        const d = await api<ListResp>(`/api/listings?${qs}`);
        setRows((prev) => (cursor && prev ? [...prev, ...d.items] : d.items));
        setMeta({ nextCursor: d.nextCursor, rentCount: d.rentCount, rentMax: d.rentMax, rentFull: d.rentFull });
      } catch (e) {
        setErr(e);
        if (!cursor) setRows([]);
      }
    },
    [status, sec, zh, q],
  );
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch for the current filters
    load();
  }, [load]);

  async function contractAction(r: Row, action: "close_contract" | "relist") {
    if (!window.confirm(action === "close_contract" ? CONTRACT_CLOSE_CONFIRM : RELIST_CONFIRM)) return;
    setErr(null);
    setRowMsg(null);
    setBusy(true);
    try {
      const next = await api<{ status: string; notice: string | null }>(`/api/listings/${r.id}/transition`, { method: "POST", json: { action } });
      setRows((prev) => prev && prev.map((x) => (x.id === r.id ? { ...x, status: next.status as Row["status"] } : x)));
      setRowMsg(next.notice ?? `${r.listingNo}: ${action === "close_contract" ? "계약 완료(비공개)로 내렸습니다. 고객 화면에서 사라졌습니다." : "다시 공개했습니다."}`);
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
  }

  async function create(secV: "rent" | "estate", ptype?: PropertyType) {
    setBusy(true);
    setErr(null);
    try {
      const l = await api<{ id: string }>("/api/listings", { method: "POST", json: secV === "rent" ? { sec: "rent" } : { sec: "estate", ptype } });
      router.push(`/admin/listings/${l.id}?new=1`);
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  }

  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <h1 style={{ fontSize: 20, margin: 0 }}>매물 관리</h1>
        {meta && meta.rentCount !== null && meta.rentMax !== null && <span className="fine">플랫폼 전체 임대 매물 {meta.rentCount} / {meta.rentMax}건</span>}
      </div>
      {canCreate && (
        <div className="asec">
          <h2>새 매물 등록</h2>
          <div className="acts-row">
            <button className="mini acc" disabled={busy || !!meta?.rentFull} onClick={() => create("rent")}>
              ＋ 새 임대 매물
            </button>
            {(Object.keys(PROPERTY_TYPES) as PropertyType[]).map((p) => (
              <button key={p} className="mini" disabled={busy} onClick={() => create("estate", p)}>
                ＋ {PROPERTY_TYPES[p].ko}
              </button>
            ))}
          </div>
          {meta?.rentFull && <p className="fine">플랫폼의 임대 매물 수가 한도에 도달해 지금은 새 임대 매물을 만들 수 없습니다. 운영자에게 문의하세요.</p>}
          <p className="fine">작성 중(draft)으로 만들어지고, 내용을 채운 뒤 &lsquo;승인 요청&rsquo;을 누르면 운영자가 검토합니다.</p>
        </div>
      )}
      <form
        className="filters"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setQ(qText);
        }}
      >
        <label htmlFor="lq" style={{ flex: "1 1 220px" }}>
          검색
          <input id="lq" type="search" value={qText} onChange={(e) => setQText(e.target.value)} placeholder="물건 번호 또는 제목" maxLength={100} />
        </label>
        <button className="mini pri" type="submit">검색</button>
        {q && (
          <button className="mini" type="button" onClick={() => { setQText(""); setQ(""); }}>검색 지우기</button>
        )}
        <label>
          상태
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">전체</option>
            {Object.entries(STATUS_KO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label>
          구분
          <select value={sec} onChange={(e) => setSec(e.target.value)}>
            <option value="">전체</option>
            {Object.entries(SEC_KO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label>
          중국어 번역
          <select value={zh} onChange={(e) => setZh(e.target.value)}>
            <option value="">전체</option>
            <option value="todo">번역 검수 대기</option>
          </select>
        </label>
      </form>
      <ErrorBox error={err} />
      {rowMsg && <p className="msg-ok" role="status">{rowMsg}</p>}
      {rows === null ? (
        <div className="empty" role="status">불러오는 중…</div>
      ) : rows.length === 0 ? (
        <div className="empty">{q ? `'${q}'에 맞는 매물이 없습니다.` : "조건에 맞는 매물이 없습니다."}</div>
      ) : (
        <div>
          {rows.map((r) => {
            const where = r.sec === "rent" ? (r.area ? RENT_AREAS[r.area as RentArea].ko : "") : r.ptype ? PROPERTY_TYPES[r.ptype as PropertyType].ko : "";
            const price = r.dealType === "SALE" ? formatWon(r.sale) : [r.deposit !== null ? `보증금 ${formatWon(r.deposit)}` : "", r.rent !== null ? `월 ${formatWon(r.rent)}` : ""].filter(Boolean).join(" · ");
            const rowAction = canClose && r.status === "approved" ? "close_contract" : canClose && r.status === "contracted" ? "relist" : null;
            return (
              <div key={r.id} style={rowAction ? { borderBottom: "1px solid var(--line)", paddingBottom: 8 } : undefined}>
              <Link className="lrow" href={`/admin/listings/${r.id}`} style={rowAction ? { borderBottom: "none" } : undefined}>
                {r.cover?.kind === "photo" ? (
                  // eslint-disable-next-line @next/next/no-img-element -- own /api/media
                  <img className="thumb" src={r.cover.url} alt="" loading="lazy" />
                ) : r.cover?.kind === "video" ? (
                  <video className="thumb" src={r.cover.url} muted preload="metadata" aria-hidden="true" />
                ) : (
                  <span className="thumb" aria-hidden="true" />
                )}
                <div>
                  <div><span className="lnocol" translate="no">{r.listingNo}</span> <b>{r.titleKo || r.titleZh || "(제목 없음)"}</b></div>
                  <div className="fine">{SEC_KO[r.sec]} · {where} · {r.officeName}</div>
                  {price && <div className="fine">{price}</div>}
                  <div className="badges">
                    <span className={`bd ${r.status}`}>{STATUS_KO[r.status]}</span>
                    {!r.officeActive && <span className="bd miss" title="중개사무소가 운영 중지되어 고객 화면에서 숨겨져 있습니다. 사무소를 '운영 중'으로 바꾸면 다시 보입니다.">사무소 운영 중지 · 고객 화면에서 숨김</span>}
                    {r.missingLegalCount > 0 && <span className="bd miss">법정 표시 미입력 {r.missingLegalCount}</span>}
                    <span className={`bd ${r.zhReviewStatus === "published" ? "pub" : ""}`}>중국어 {r.zhReviewStatus ? REVIEW_KO[r.zhReviewStatus] : "없음"}</span>
                    {r.zhStale && <span className="bd pending">중국어 원문 변경됨 · 재검수 필요</span>}
                    {r.rejectReason && r.status === "draft" && <span className="bd miss">반려됨</span>}
                  </div>
                </div>
                <span className="mini" aria-hidden="true">열기</span>
              </Link>
              {rowAction && (
                <div className="acts-row" style={{ paddingLeft: 76 }}>
                  <button type="button" className={`mini${rowAction === "relist" ? " pri" : ""}`} disabled={busy} onClick={() => contractAction(r, rowAction)}>
                    {rowAction === "close_contract" ? "계약 완료(비공개)로 내리기" : "다시 공개"}
                    <span className="sr-only"> ({r.listingNo})</span>
                  </button>
                </div>
              )}
              </div>
            );
          })}
          {meta?.nextCursor && (
            <button className="mini" style={{ marginTop: 12 }} onClick={() => load(meta.nextCursor!)}>더 보기</button>
          )}
        </div>
      )}
    </>
  );
}
