"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { SHOP_CATEGORIES, ITEM_CONDITIONS, TOUR_AREAS, PARTNER_CATEGORIES, TRAVEL_UNITS, type ShopCategory, type ItemCondition } from "@/lib/content-fields";
import { formatWon } from "@/lib/money";
import type { toStaffContentRow } from "@/server/content/serialize";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { CONTENT_TYPE_KO, REVIEW_KO, STATUS_KO, contentSlugsFor, fmtDateTime, type ContentSlug } from "./labels";
import { useMe } from "./StaffShell";

/** partnerInactive: the agency / supplier is deactivated (거래 중단) → hidden from customers whatever the status */
type Row = ReturnType<typeof toStaffContentRow> & { partnerInactive?: boolean };
interface ListResp { items: Row[]; nextCursor: string | null }

/** who may create (UI hint; the server checks canCreateContent) */
export function canCreate(me: { role: string; permissions: string[]; agencyId?: string | null }, slug: ContentSlug) {
  if (me.permissions.includes("content:manage")) return true;
  if (me.role === "SELLER") return slug === "shop-items";
  if (me.role === "AGENCY") return (slug === "tours" || slug === "travel-products") && !!me.agencyId;
  return false;
}

/** one-line summary of the type-specific fields */
export function rowSummary(slug: ContentSlug, r: Record<string, unknown>): string {
  const won = (v: unknown) => (typeof v === "number" ? formatWon(v) : "");
  switch (slug) {
    case "shop-items":
      return [SHOP_CATEGORIES[r.cat as ShopCategory]?.ko, ITEM_CONDITIONS[r.cond as ItemCondition]?.ko, won(r.price), r.soldOut ? "품절" : `재고 ${r.stock}`].filter(Boolean).join(" · ");
    case "tours":
      return [r.area ? TOUR_AREAS[r.area as string]?.ko : "", r.wechatId ? `위챗 ${r.wechatId}` : ""].filter(Boolean).join(" · ");
    case "travel-products":
      return [won(r.price) && `${won(r.price)} / ${TRAVEL_UNITS[r.unit as string]?.ko ?? ""}`, r.days ? `${r.days}일` : "", r.minPeople || r.capacity ? `${r.minPeople ?? 1}~${r.capacity ?? ""}명` : ""].filter(Boolean).join(" · ");
    case "partners":
      return [r.name as string, PARTNER_CATEGORIES[r.category as string]?.ko, r.couponCode ? `쿠폰 ${r.couponCode}` : ""].filter(Boolean).join(" · ");
  }
}

/** 콘텐츠 목록: type tabs (by role), status chips, search; suppliers see only their own items (server-scoped). */
export function ContentList({ slug }: { slug: ContentSlug }) {
  const me = useMe();
  const slugs = contentSlugsFor(me.role);
  const supplier = ["SELLER", "AGENCY", "ADVERTISER"].includes(me.role);
  const [status, setStatus] = useState("");
  const [cat, setCat] = useState("");
  const [qText, setQText] = useState("");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);

  const load = useCallback(
    async (cursor?: string) => {
      setErr(null);
      const qs = new URLSearchParams();
      if (status) qs.set("status", status);
      if (q.trim()) qs.set("q", q.trim());
      if (cat && slug === "shop-items") qs.set("cat", cat);
      if (cursor) qs.set("cursor", cursor);
      try {
        const d = await api<ListResp>(`/api/content/${slug}?${qs}`);
        setRows((prev) => (cursor && prev ? [...prev, ...d.items] : d.items));
        setNext(d.nextCursor);
      } catch (e) {
        setErr(e);
        if (!cursor) setRows([]);
      }
    },
    [slug, status, q, cat],
  );
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch for the current filters
    load();
  }, [load]);

  if (!slugs.includes(slug)) return <div className="empty" role="alert">이 계정은 {CONTENT_TYPE_KO[slug]}을(를) 관리하지 않습니다.</div>;

  return (
    <>
      {slugs.length > 1 && (
        <nav className="chips2" aria-label="콘텐츠 종류">
          {slugs.map((s) => (
            <Link key={s} className="pill" href={`/admin/content/${s}`} aria-current={s === slug ? "true" : undefined}>{CONTENT_TYPE_KO[s]}</Link>
          ))}
        </nav>
      )}
      <div className="row" style={{ marginBottom: 12 }}>
        <h1 style={{ fontSize: 20, margin: 0 }}>{supplier ? `내 ${CONTENT_TYPE_KO[slug]}` : CONTENT_TYPE_KO[slug]}</h1>
        {canCreate(me, slug) && <Link className="mini acc" href={`/admin/content/${slug}/new`}>＋ 새 {CONTENT_TYPE_KO[slug]} 등록</Link>}
      </div>
      {supplier && (
        <p className="fine" style={{ marginTop: 0 }}>
          직접 등록·수정한 뒤 &lsquo;승인 요청&rsquo;을 누르면 운영자가 확인하고 공개합니다. 공개된 항목을 고치면 다시 승인 대기가 됩니다.
          {me.role === "ADVERTISER" ? " 상점 페이지는 운영자가 만들어 드립니다." : ""}
        </p>
      )}
      <div className="chips2" role="group" aria-label="상태">
        <button className="pill" aria-pressed={status === ""} onClick={() => setStatus("")}>전체</button>
        {Object.entries(STATUS_KO).map(([k, v]) => (
          <button key={k} className="pill" aria-pressed={status === k} onClick={() => setStatus(k)}>{v}</button>
        ))}
      </div>
      <form className="filters" role="search" onSubmit={(e) => { e.preventDefault(); setQ(qText); }}>
        <label htmlFor="cq" style={{ flex: "1 1 220px" }}>
          검색
          <input id="cq" type="search" value={qText} onChange={(e) => setQText(e.target.value)} placeholder={supplier ? "제목(한국어·중국어)" : "제목(한국어·중국어) 또는 ID"} maxLength={100} />
        </label>
        <button className="mini pri" type="submit">검색</button>
        {q && <button className="mini" type="button" onClick={() => { setQText(""); setQ(""); }}>검색 지우기</button>}
        {slug === "shop-items" && (
          <label>
            분류
            <select value={cat} onChange={(e) => setCat(e.target.value)}>
              <option value="">전체</option>
              {Object.entries(SHOP_CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v.ko}</option>)}
            </select>
          </label>
        )}
      </form>
      <ErrorBox error={err} />
      {rows === null ? (
        <div className="empty" role="status">불러오는 중…</div>
      ) : rows.length === 0 ? (
        <div className="empty">{q ? `'${q}'에 맞는 항목이 없습니다.` : "조건에 맞는 항목이 없습니다."}</div>
      ) : (
        <div>
          {rows.map((r) => {
            const thumb = r.cover ? (r.cover.thumbUrl ?? (r.cover.kind === "photo" ? r.cover.url : null)) : null;
            return (
              <Link key={r.id} className="lrow" href={`/admin/content/${slug}/${r.id}`}>
                {thumb ? (
                  // eslint-disable-next-line @next/next/no-img-element -- own /api/media thumbnail
                  <img className="thumb" src={thumb} alt="" loading="lazy" />
                ) : (
                  <span className="thumb" aria-hidden="true" />
                )}
                <div>
                  <b>{r.titleKo || r.titleZh || "(제목 없음)"}</b>
                  <div className="fine">{rowSummary(slug, r as unknown as Record<string, unknown>)}</div>
                  <div className="badges">
                    <span className={`bd ${r.status}`}>{STATUS_KO[r.status]}</span>
                    {r.partnerInactive && <span className="bd miss" title={r.type === "SHOP_ITEM" ? "매입처(상품 공급자)가 거래 중지되어 고객 화면에서 숨겨져 있습니다. 공급자를 '거래 중'으로 바꾸면 다시 보입니다." : "여행사가 거래 중지되어 고객 화면에서 숨겨져 있습니다. 여행사를 '거래 중'으로 바꾸면 다시 보입니다."}>거래 중지 · 고객 화면에서 숨김</span>}
                    {r.missingCount > 0 && <span className="bd miss">공개 전 필요 {r.missingCount}</span>}
                    {"purchase" in r && r.purchase?.flag && <span className="bd pending" title="플랫폼 매입 상품의 공급자·매입가가 없습니다 (운영자 전용 정보)">매입가 미입력</span>}
                    {"purchase" in r && r.purchase?.marginEstimate && r.purchase.marginEstimate.amount < 0 && <span className="bd miss">역마진</span>}
                    <span className={`bd ${r.zhReviewStatus === "published" ? "pub" : ""}`}>중국어 {r.zhReviewStatus ? REVIEW_KO[r.zhReviewStatus] : "없음"}</span>
                    {r.zhStale && <span className="bd pending">원문 변경됨 · 재검수 필요</span>}
                    {r.rejectReason && r.status === "draft" && <span className="bd miss">반려됨</span>}
                    <span className="bd">수정 {fmtDateTime(r.updatedAt)}</span>
                  </div>
                </div>
                <span className="mini" aria-hidden="true">열기</span>
              </Link>
            );
          })}
          {next && <button className="mini" style={{ marginTop: 12 }} onClick={() => load(next)}>더 보기</button>}
        </div>
      )}
    </>
  );
}
