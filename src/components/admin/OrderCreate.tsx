"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { getInquiry } from "@/server/inquiries/service";
import type { createOrder } from "@/server/commerce/orders";
import type { lookupCustomers } from "@/server/commerce/customer-lookup";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { INQ_KIND_KO } from "./labels";
import { parseWon, won } from "./OrderLabels";

type Inquiry = Awaited<ReturnType<typeof getInquiry>>;
type Created = Awaited<ReturnType<typeof createOrder>>;
type Customer = Awaited<ReturnType<typeof lookupCustomers>>["items"][number];
interface Item {
  id: string;
  titleKo: string | null;
  status: string;
  price: number | null;
  stock?: number | null;
  unit?: string | null;
  minPeople?: number | null;
  capacity?: number | null;
  sellerType?: string;
  agencyId?: string | null;
}
interface StoreOpt { id: string; code: string; name: string }

const SLUG = { SHOP: "shop-items", TRAVEL: "travel-products" } as const;
const INQ_ORDER_KIND: Record<string, "SHOP" | "TRAVEL"> = { SHOP: "SHOP", TOUR: "TRAVEL", TRAVEL: "TRAVEL" };

/**
 * 주문 만들기. ?inquiryId= → from a SHOP / TOUR inquiry (customer, attributed store and interpreter come from the
 * inquiry; the server rejects userId / storeId then). Otherwise a direct order (kind + approved item).
 */
export function OrderCreate() {
  const router = useRouter();
  const [inquiryId, setInquiryId] = useState<string | null | undefined>(undefined);
  const [inq, setInq] = useState<Inquiry | null>(null);
  const [kind, setKind] = useState<"SHOP" | "TRAVEL">("SHOP");
  const [items, setItems] = useState<Item[]>([]);
  const [itemId, setItemId] = useState("");
  const [item, setItem] = useState<Item | null>(null);
  const [qty, setQty] = useState("1");
  const [unitPrice, setUnitPrice] = useState("");
  const [priceNote, setPriceNote] = useState("");
  const [serviceDate, setServiceDate] = useState("");
  /** chosen customer account (optional) — found by WeChat ID / name, never typed as an internal id */
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [custQ, setCustQ] = useState("");
  const [custHits, setCustHits] = useState<Customer[] | null>(null);
  const [custErr, setCustErr] = useState<unknown>(null);
  const [storeId, setStoreId] = useState("");
  const [stores, setStores] = useState<StoreOpt[]>([]);
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("inquiryId");
    const h = setTimeout(() => setInquiryId(id), 0);
    return () => clearTimeout(h);
  }, []);

  // from inquiry: load it (PII access is logged by the server — the operator is handling this inquiry)
  useEffect(() => {
    if (!inquiryId) return;
    api<Inquiry>(`/api/inquiries/${inquiryId}`).then(
      (d) => {
        setInq(d);
        const k = INQ_ORDER_KIND[d.kind];
        if (k) setKind(k);
        if (d.target?.id) setItemId(d.target.id);
        if (k === "TRAVEL") {
          if (d.people) setQty(String(d.people));
          const date = d.moveIn ?? (typeof d.details?.date === "string" ? d.details.date : "");
          if (date) setServiceDate(date);
        }
      },
      setErr,
    );
  }, [inquiryId]);

  // direct: item choices + stores
  useEffect(() => {
    if (inquiryId !== null) return;
    let live = true;
    api<{ items: Item[] }>(`/api/content/${SLUG[kind]}?status=approved&take=100`).then((d) => live && setItems(d.items), (e) => live && setErr(e));
    return () => {
      live = false;
    };
  }, [kind, inquiryId]);
  useEffect(() => {
    if (inquiryId !== null) return;
    api<{ items: StoreOpt[] }>("/api/admin/stores?take=200").then((d) => setStores(d.items), () => {});
  }, [inquiryId]);

  // chosen item details (price, stock, people limits)
  useEffect(() => {
    if (!itemId) return;
    let live = true;
    api<Item>(`/api/content/${SLUG[kind]}/${itemId}`).then(
      (d) => {
        if (!live) return;
        setItem(d);
        setUnitPrice(d.price !== null && d.price !== undefined ? String(d.price) : "");
      },
      (e) => live && setErr(e),
    );
    return () => {
      live = false;
    };
  }, [itemId, kind]);

  const price = parseWon(unitPrice);
  const q = Number(qty);
  const priceDiffers = item?.price !== null && item?.price !== undefined && price !== null && price !== item.price;
  const total = price !== null && Number.isInteger(q) && q > 0 ? price * q : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    const body: Record<string, unknown> = { qty: q };
    if (inquiryId) body.inquiryId = inquiryId;
    else body.kind = kind;
    if (itemId && (!inquiryId || itemId !== inq?.target?.id)) body.itemId = itemId;
    if (price !== null && price !== item?.price) body.unitPrice = price;
    if (priceDiffers) body.priceNote = priceNote.trim();
    if (kind === "TRAVEL" && serviceDate) body.serviceDate = serviceDate;
    if (!inquiryId && customer) body.userId = customer.id;
    if (!inquiryId && storeId) body.storeId = storeId;
    if (memo.trim()) body.memo = memo.trim();
    setBusy(true);
    try {
      const r = await api<Created>("/api/admin/orders", { method: "POST", json: body });
      router.push(`/admin/orders/${r.order.id}?created=1${r.warnings.length ? `&w=${r.warnings.join(",")}` : ""}`);
    } catch (e2) {
      setErr(e2);
      setBusy(false);
    }
  }

  async function findCustomer() {
    setCustErr(null);
    setCustHits(null);
    const q = custQ.trim();
    if (q.length < 2) return setCustErr(new Error("위챗 ID 또는 이름을 2자 이상 입력하세요."));
    try {
      setCustHits((await api<{ items: Customer[] }>(`/api/admin/customers/lookup?q=${encodeURIComponent(q)}`)).items);
    } catch (e2) {
      setCustErr(e2);
    }
  }
  const custLabel = (c: Customer) => [c.nickname || c.name || "(이름 없음)", c.wechatId ? `위챗 ${c.wechatId}` : ""].filter(Boolean).join(" · ") + (c.active ? "" : " (사용 중지)");

  if (inquiryId === undefined) return <p className="fine" role="status">불러오는 중…</p>;
  const fromInq = !!inquiryId;
  const inqOk = !fromInq || (inq && INQ_ORDER_KIND[inq.kind]);

  return (
    <>
      <p><Link href={fromInq ? `/admin/inquiries/${inquiryId}` : "/admin/orders"}>← {fromInq ? "문의로" : "주문 목록"}</Link></p>
      <h1 style={{ fontSize: 20, margin: "0 0 10px" }}>주문 만들기 {fromInq ? "(문의에서)" : "(직접)"}</h1>
      <ErrorBox error={err} />
      {fromInq && inq && !INQ_ORDER_KIND[inq.kind] && (
        <div className="missing" role="alert">쇼핑·여행 문의에서만 주문을 만들 수 있습니다 (이 문의: {INQ_KIND_KO[inq.kind] ?? inq.kind}).</div>
      )}
      {fromInq && !inq && !err && <p className="fine" role="status">문의를 불러오는 중…</p>}
      {inqOk && (!fromInq || inq) && (
        <form className="f asec" onSubmit={submit} style={{ maxWidth: 640 }}>
          {fromInq && inq && (
            <div className="note">
              문의 {INQ_KIND_KO[inq.kind] ?? inq.kind} · {inq.target?.title || "(상품 정보 없음)"} · 고객 {inq.wechatIdMasked}
              {inq.store ? ` · 귀속 매장 ${inq.store.code} ${inq.store.name}` : " · 귀속 매장 없음"}
              {inq.interpreter ? ` · 통역원 ${inq.interpreter.name}` : ""}
              <div className="fine">고객·귀속 매장·통역원은 문의 기록을 따릅니다. 매장을 바꾸려면 문의의 귀속 매장 변경을 쓰세요.</div>
            </div>
          )}
          {!fromInq && (
            <div className="two">
              <label>
                종류 *
                <select value={kind} onChange={(e) => { setKind(e.target.value as "SHOP" | "TRAVEL"); setItemId(""); setItem(null); }}>
                  <option value="SHOP">쇼핑</option>
                  <option value="TRAVEL">여행</option>
                </select>
              </label>
              <label>
                상품 (공개된 상품) *
                <select value={itemId} onChange={(e) => setItemId(e.target.value)} required>
                  <option value="">선택하세요</option>
                  {items.map((it) => <option key={it.id} value={it.id}>{it.titleKo ?? it.id} · {won(it.price)}</option>)}
                </select>
              </label>
            </div>
          )}
          {item && (
            <p className="fine" style={{ margin: 0 }}>
              상품 가격 {won(item.price)}
              {kind === "SHOP" && item.stock !== undefined ? ` · 재고 ${item.stock ?? "—"}개` : ""}
              {kind === "TRAVEL" ? ` · ${item.unit === "per_person" ? "1인당" : "1대(팀)당"}${item.minPeople ? ` · 최소 ${item.minPeople}명` : ""}${item.capacity ? ` · 최대 ${item.capacity}명` : ""}` : ""}
            </p>
          )}
          <div className="two">
            <label>
              수량{kind === "TRAVEL" && item?.unit === "per_person" ? " (인원)" : ""} *
              <input type="number" min={1} max={1000} inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} required />
            </label>
            <label>
              단가 (원)
              <input inputMode="numeric" value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} />
            </label>
          </div>
          {priceDiffers && (
            <label>
              상품 가격과 다른 이유 * (예: 협의 할인)
              <input value={priceNote} onChange={(e) => setPriceNote(e.target.value)} maxLength={300} required />
            </label>
          )}
          {kind === "TRAVEL" && (
            <label>
              이용일 (여행 날짜) *
              <input type="date" value={serviceDate} onChange={(e) => setServiceDate(e.target.value)} required />
            </label>
          )}
          {!fromInq && (
            <div className="two">
              <div>
                {customer ? (
                  <>
                    <span className="lbl">고객 (선택)</span>
                    <div className="acts-row">
                      <b>{custLabel(customer)}</b>
                      <button type="button" className="mini" onClick={() => setCustomer(null)}>고객 빼기</button>
                    </div>
                  </>
                ) : (
                  <>
                    <label htmlFor="oc-cust">
                      고객 (선택 · 회원 고객이면 위챗 ID 또는 이름으로 찾기)
                      <input
                        id="oc-cust" value={custQ} maxLength={60} placeholder="예: wxid 또는 닉네임"
                        onChange={(e) => setCustQ(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            findCustomer();
                          }
                        }}
                      />
                    </label>
                    <button type="button" className="mini" style={{ marginTop: 6 }} onClick={findCustomer}>찾기</button>
                    <ErrorBox error={custErr} />
                    {custHits && custHits.length === 0 && <p className="fine">맞는 회원 고객이 없습니다. 비워 두어도 주문을 만들 수 있습니다.</p>}
                    {custHits && custHits.length > 0 && (
                      <ul className="hist" aria-label="찾은 고객">
                        {custHits.map((c) => (
                          <li key={c.id}>
                            <button type="button" className="mini" onClick={() => { setCustomer(c); setCustHits(null); }}>선택</button> {custLabel(c)}
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </div>
              <label>
                귀속 매장 (선택)
                <select value={storeId} onChange={(e) => setStoreId(e.target.value)}>
                  <option value="">없음</option>
                  {stores.map((s) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
                </select>
              </label>
            </div>
          )}
          <label>
            메모 (선택, 직원용)
            <textarea rows={2} value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={1000} />
          </label>
          <p className="ro" aria-live="polite">주문 금액 <b className="money">{total === null ? "—" : won(total)}</b> · 결제 대기 상태로 만들어집니다. 수수료 배분과 환불 규정은 지금 시점 기준으로 고정됩니다.</p>
          <button className="mini pri" type="submit" disabled={busy || (!fromInq && !itemId) || total === null}>{busy ? "만드는 중…" : "주문 만들기"}</button>
        </form>
      )}
    </>
  );
}
