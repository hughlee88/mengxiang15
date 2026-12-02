"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import type { listOrders } from "@/server/commerce/orders";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { fmtDateTime } from "./labels";
import { CATEGORY_KO, ORDER_KIND_KO, ORDER_STATUS_BD, ORDER_STATUS_KO, SELLER_TYPE_KO, won } from "./OrderLabels";

type ListRes = Awaited<ReturnType<typeof listOrders>>;
export type OrderRow = ListRes["items"][number];
interface StoreOpt { id: string; code: string; name: string }

interface Filters {
  status: string;
  kind: string;
  seller: string; // "SELLER|id" | "AGENCY|id" | "PLATFORM|"
  storeId: string;
  q: string;
  from: string;
  to: string;
  dateField: "created" | "paid";
  inquiryId: string;
}
const EMPTY: Filters = { status: "", kind: "", seller: "", storeId: "", q: "", from: "", to: "", dateField: "created", inquiryId: "" };

function queryOf(f: Filters) {
  const sp = new URLSearchParams();
  if (f.status) sp.set("status", f.status);
  if (f.kind) sp.set("kind", f.kind);
  if (f.seller) {
    const [t, id] = f.seller.split("|");
    sp.set("sellerType", t!);
    if (id) sp.set("sellerId", id);
  }
  if (f.storeId) sp.set("storeId", f.storeId);
  if (f.q.trim()) sp.set("q", f.q.trim());
  if (f.inquiryId) sp.set("inquiryId", f.inquiryId);
  if (f.from || f.to) {
    if (f.from) sp.set("from", f.from);
    if (f.to) sp.set("to", f.to);
    sp.set("dateField", f.dateField);
  }
  return sp.toString();
}

/** 주문 목록 (건별): 상태 · 종류 · 공급자 · 귀속 매장 · 주문번호 · 기간(생성일/결제일) filters. ADMIN. */
export function OrderList() {
  const [f, setF] = useState<Filters>(EMPTY);
  const [applied, setApplied] = useState<Filters | null>(null);
  const [res, setRes] = useState<ListRes | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [stores, setStores] = useState<StoreOpt[]>([]);
  const [sellers, setSellers] = useState<Map<string, string>>(new Map());

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const init = { ...EMPTY, inquiryId: sp.get("inquiryId") ?? "", status: sp.get("status") ?? "", q: sp.get("q") ?? "" };
    const h = setTimeout(() => {
      setF(init);
      setApplied(init);
    }, 0);
    api<{ items: StoreOpt[] }>("/api/admin/stores?take=200").then((d) => setStores(d.items), () => {});
    return () => clearTimeout(h);
  }, []);

  useEffect(() => {
    if (!applied) return;
    let live = true;
    api<ListRes>(`/api/admin/orders?${queryOf(applied)}`).then(
      (d) => {
        if (!live) return;
        setRes(d);
        setErr(null);
        // supplier options grow from the orders seen (no separate supplier directory API)
        setSellers((prev) => {
          const m = new Map(prev);
          for (const o of d.items) m.set(`${o.sellerType}|${o.sellerId ?? ""}`, o.sellerType === "PLATFORM" ? SELLER_TYPE_KO.PLATFORM : `${SELLER_TYPE_KO[o.sellerType]} · ${o.sellerName ?? o.sellerId}`);
          return m.size === prev.size ? prev : m;
        });
      },
      (e) => live && setErr(e),
    );
    return () => {
      live = false;
    };
  }, [applied]);

  const set = (k: keyof Filters, v: string) => setF((x) => ({ ...x, [k]: v }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setApplied({ ...f });
  };
  const totals = useMemo(() => {
    const items = res?.items ?? [];
    return { n: items.length, amount: items.reduce((a, o) => a + o.amount, 0), refund: items.reduce((a, o) => a + o.refundAmount, 0) };
  }, [res]);

  return (
    <>
      <div className="row" style={{ marginBottom: 10 }}>
        <h1 style={{ fontSize: 20, margin: 0 }}>주문 (쇼핑·여행)</h1>
        <Link className="mini pri" href="/admin/orders/new">+ 주문 직접 만들기</Link>
      </div>
      <p className="fine" style={{ marginTop: 0 }}>
        1차는 PG 없이 운영자가 결제를 확인합니다. 문의에서 만들려면 상담 상세(쇼핑·여행 문의)의 &lsquo;주문 만들기&rsquo;를 누르세요.
      </p>
      <form className="filters" onSubmit={submit} aria-label="주문 검색">
        <label>
          상태
          <select value={f.status} onChange={(e) => set("status", e.target.value)}>
            <option value="">전체</option>
            {Object.entries(ORDER_STATUS_KO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label>
          종류
          <select value={f.kind} onChange={(e) => set("kind", e.target.value)}>
            <option value="">전체</option>
            <option value="SHOP">쇼핑</option>
            <option value="TRAVEL">여행</option>
          </select>
        </label>
        <label>
          공급자
          <select value={f.seller} onChange={(e) => set("seller", e.target.value)}>
            <option value="">전체</option>
            <option value="PLATFORM|">{SELLER_TYPE_KO.PLATFORM}</option>
            {[...sellers].filter(([k]) => !k.startsWith("PLATFORM")).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label>
          귀속 매장
          <select value={f.storeId} onChange={(e) => set("storeId", e.target.value)}>
            <option value="">전체</option>
            {stores.map((s) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
          </select>
        </label>
        <label>
          주문번호
          <input value={f.q} onChange={(e) => set("q", e.target.value)} placeholder="예: O-00012" maxLength={20} />
        </label>
        <label>
          기간 기준
          <select value={f.dateField} onChange={(e) => set("dateField", e.target.value)}>
            <option value="created">주문 생성일</option>
            <option value="paid">결제일</option>
          </select>
        </label>
        <label>
          시작일
          <input type="date" value={f.from} onChange={(e) => set("from", e.target.value)} max={f.to || undefined} />
        </label>
        <label>
          종료일
          <input type="date" value={f.to} onChange={(e) => set("to", e.target.value)} min={f.from || undefined} />
        </label>
        <button className="mini pri" type="submit">조회</button>
        <button className="mini" type="button" onClick={() => { setF(EMPTY); setApplied(EMPTY); }}>초기화</button>
      </form>
      {applied?.inquiryId && <p className="note">문의 하나의 주문만 보는 중입니다. <Link href={`/admin/inquiries/${applied.inquiryId}`}>문의 보기</Link></p>}
      <ErrorBox error={err} />
      {!res ? (
        !err && <p className="fine" role="status">불러오는 중…</p>
      ) : res.items.length === 0 ? (
        <div className="empty">조건에 맞는 주문이 없습니다.</div>
      ) : (
        <>
          <p className="fine" role="status">
            {totals.n}건 · 주문 금액 {won(totals.amount)} · 환불 {won(totals.refund)}
            {res.period ? ` · 기간 ${res.period.from} ~ ${res.period.to}` : ""}
            {res.items.length >= 500 ? " · 최근 500건까지만 표시" : ""}
          </p>
          <div className="tblwrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th scope="col">주문번호</th><th scope="col">상품</th><th scope="col">공급자</th><th scope="col">금액</th>
                  <th scope="col">상태</th><th scope="col">결제</th><th scope="col">귀속 매장</th><th scope="col">정산 월</th><th scope="col">생성</th>
                </tr>
              </thead>
              <tbody>
                {res.items.map((o) => (
                  <tr key={o.id}>
                    <td className="nw"><Link className="rowlink" href={`/admin/orders/${o.id}`}>{o.orderNo}</Link></td>
                    <td>
                      <b>{o.itemTitle || "(제목 없음)"}</b>
                      <div className="fine">{ORDER_KIND_KO[o.kind]} · {CATEGORY_KO[o.category] ?? o.category}{o.serviceDate ? ` · 이용일 ${o.serviceDate}` : ""}</div>
                    </td>
                    <td>{o.sellerType === "PLATFORM" ? SELLER_TYPE_KO.PLATFORM : (o.sellerName ?? o.sellerId)}</td>
                    <td className="money nw">
                      {won(o.amount)}
                      <div className="fine">{o.qty}개 × {won(o.unitPrice)}</div>
                      {o.refundAmount > 0 && <div className="fine">환불 {won(o.refundAmount)}</div>}
                    </td>
                    <td className="nw"><span className={`bd ${ORDER_STATUS_BD[o.status] ?? ""}`}>{ORDER_STATUS_KO[o.status] ?? o.status}</span></td>
                    <td className="nw fine">{o.payment ? fmtDateTime(o.payment.paidAt) : "—"}</td>
                    <td className="fine">{o.storeName ?? "—"}</td>
                    <td className="nw">{o.settleMonth ?? <span className="fine">미정</span>}</td>
                    <td className="nw fine">{fmtDateTime(o.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
