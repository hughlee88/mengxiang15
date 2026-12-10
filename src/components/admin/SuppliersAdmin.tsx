"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import Link from "next/link";
import type { getSupplier, listSellers, listSuppliers } from "@/server/commerce/suppliers";
import { confirmDeactivation } from "./partner-confirm";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { OrderDialog } from "./OrderDialog";
import { won } from "./OrderLabels";

type SupplierList = Awaited<ReturnType<typeof listSuppliers>>;
type SupplierFull = Awaited<ReturnType<typeof getSupplier>>;
type SellerList = Awaited<ReturnType<typeof listSellers>>;

const TABS = [
  { key: "sellers", label: "직접 판매자" },
  { key: "suppliers", label: "상품 공급자" },
] as const;
type TabKey = (typeof TABS)[number]["key"];

const USER_STATUS_KO: Record<string, string> = { ACTIVE: "사용 중", DISABLED: "사용 안 함" };

/**
 * /admin/suppliers — 상품공급자·판매자 (owner decision 2026-12-09, ADMIN). Two tabs:
 *  · 직접 판매자: SELLER accounts (sell their own items; the platform keeps a fee from the product fee split)
 *  · 상품 공급자: businesses the platform buys platform-listed items from (매입가 × 수량 is owed at customer receipt)
 */
export function SuppliersAdmin() {
  const [tab, setTab] = useState<TabKey>("sellers");
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    const h = setTimeout(() => {
      if (t === "suppliers" || t === "sellers") setTab(t);
    }, 0);
    return () => clearTimeout(h);
  }, []);
  const choose = (t: TabKey) => {
    setTab(t);
    const u = new URL(window.location.href);
    u.searchParams.set("tab", t);
    window.history.replaceState(null, "", u.toString());
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const n = (i + (e.key === "ArrowRight" ? 1 : -1) + TABS.length) % TABS.length;
    choose(TABS[n]!.key);
    refs.current[n]?.focus();
  };
  return (
    <>
      <h1 style={{ fontSize: 20, margin: "0 0 6px" }}>상품공급자·판매자</h1>
      <p className="fine" style={{ marginTop: 0 }}>
        쇼핑 상품을 공급하는 쪽은 두 가지입니다. <b>직접 판매자</b>는 자기 계정으로 상품을 올리고 플랫폼이 수수료를 뗀 나머지를 받습니다.
        <b> 상품 공급자</b>는 플랫폼이 상품을 사 와서(매입) 파는 업체로, 고객이 받은 달에 매입가 × 수량을 정산합니다.
      </p>
      <div className="chips2" role="tablist" aria-label="공급자 종류" style={{ margin: "0 0 12px" }}>
        {TABS.map((t, i) => (
          <button
            key={t.key}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`sp-tab-${t.key}`}
            aria-selected={tab === t.key}
            aria-controls={`sp-panel-${t.key}`}
            tabIndex={tab === t.key ? 0 : -1}
            className="pill"
            onClick={() => choose(t.key)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`sp-panel-${tab}`} aria-labelledby={`sp-tab-${tab}`}>
        {tab === "sellers" ? <SellersTab /> : <SuppliersTab />}
      </div>
    </>
  );
}

function SellersTab() {
  const [data, setData] = useState<SellerList | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    api<SellerList>("/api/admin/shop-sellers").then((d) => live && setData(d), (e) => live && setErr(e));
    return () => {
      live = false;
    };
  }, []);
  return (
    <section className="asec" aria-labelledby="sp-sellers">
      <div className="row" style={{ alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <h2 id="sp-sellers" style={{ margin: 0 }}>직접 판매자 (판매자 계정)</h2>
        <span style={{ flex: 1 }} />
        <Link className="mini" href="/admin/accounts">판매자 계정 만들기·관리</Link>
      </div>
      <p className="fine">
        판매자가 자기 상품을 등록합니다(운영자 승인 후 공개). 운영자도 판매자 대신 상품을 올릴 수 있습니다. 플랫폼 수수료율은 상품마다 &lsquo;수수료 배분&rsquo;에서 정하고, 판매자는
        나머지를 받습니다 (기본: 플랫폼 10% + 부가세, QR매장 0%). 정산은 &lsquo;쇼핑·여행 정산&rsquo;의 판매자 정산서로 합니다.
      </p>
      <ErrorBox error={err} />
      {!data ? (
        !err && <p className="fine" role="status">불러오는 중…</p>
      ) : data.items.length === 0 ? (
        <p className="fine">판매자 계정이 없습니다. &lsquo;사무소·직원 계정&rsquo;에서 역할을 &lsquo;판매자&rsquo;로 골라 만드세요.</p>
      ) : (
        <div className="tblwrap">
          <table className="tbl">
            <thead>
              <tr>
                <th scope="col">판매자</th><th scope="col">상태</th><th scope="col">상품</th><th scope="col">플랫폼 수수료</th><th scope="col">{data.month} 이행</th><th scope="col">관리</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((s) => (
                <tr key={s.id}>
                  <td>{s.name || "(이름 없음)"}<div className="fine">{s.emailMasked}</div></td>
                  <td className="nw"><span className={`bd ${s.status === "ACTIVE" ? "approved" : "hidden"}`}>{USER_STATUS_KO[s.status] ?? s.status}</span></td>
                  <td className="nw">{s.items}개<div className="fine">공개 {s.approvedItems} · 승인 대기 {s.pendingItems}</div></td>
                  <td>{s.fees.length ? s.fees.map((f) => <div key={f.text}>{f.text} <span className="fine">({f.items}개)</span></div>) : <span className="fine">상품 없음</span>}</td>
                  <td className="nw">{s.monthOrders}건<div className="fine">{won(s.monthSales)}</div></td>
                  <td className="nw">
                    <Link className="mini sm" href={`/admin/content/shop-items/new?seller=${encodeURIComponent(s.id)}`}>대신 상품 등록</Link>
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

const EMPTY = { name: "", bizRegNo: "", contactName: "", phone: "", email: "", bankMemo: "", memo: "", active: true };
type Form = typeof EMPTY;

function SuppliersTab() {
  const [data, setData] = useState<SupplierList | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [edit, setEdit] = useState<null | "new" | string>(null);
  const load = useCallback(async () => {
    try {
      setData(await api<SupplierList>("/api/admin/shop-suppliers"));
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, []);
  useEffect(() => {
    const h = setTimeout(load, 0);
    return () => clearTimeout(h);
  }, [load]);
  return (
    <section className="asec" aria-labelledby="sp-suppliers">
      <div className="row" style={{ alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <h2 id="sp-suppliers" style={{ margin: 0 }}>상품 공급자 (플랫폼 매입처)</h2>
        <span style={{ flex: 1 }} />
        <button className="mini pri" type="button" onClick={() => setEdit("new")}>새 공급자 등록</button>
      </div>
      <p className="fine">
        플랫폼이 상품을 사 와서 파는 업체입니다 (로그인 계정 없음). 쇼핑 상품 편집에서 &lsquo;플랫폼 매입 상품&rsquo;을 고르고 공급자·매입가를 넣으면, 고객이 받은 달에
        매입가 × 수량이 이 공급자에게 줄 돈으로 잡히고 월 결산 때 공급자 정산서가 만들어집니다. 연락처·사업자번호·계좌 메모는 운영자만 보며, 열람 기록이 남습니다.
      </p>
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      <ErrorBox error={err} />
      {data && (
        <p className="note">
          플랫폼 자체 재고 상품 {data.platformItems.ownStock}개 · 공급자·매입가가 없는 플랫폼 상품 {data.platformItems.withoutPurchaseInfo}개
          {data.platformItems.withoutPurchaseInfo > 0 && <> (<Link href="/admin/content/shop-items">쇼핑 상품 목록</Link>에서 &lsquo;매입가 미입력&rsquo; 표시)</>}
        </p>
      )}
      {!data ? (
        !err && <p className="fine" role="status">불러오는 중…</p>
      ) : data.items.length === 0 ? (
        <p className="fine">등록된 공급자가 없습니다.</p>
      ) : (
        <div className="tblwrap">
          <table className="tbl">
            <thead>
              <tr>
                <th scope="col">업체명</th><th scope="col">상태</th><th scope="col">담당자·연락처</th><th scope="col">상품</th>
                <th scope="col">{data.month} 매입 대금</th><th scope="col">미정산</th><th scope="col">관리</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((s) => (
                <tr key={s.id}>
                  <td>{s.name}{s.hasBizRegNo ? <div className="fine">사업자번호 있음</div> : null}</td>
                  <td className="nw"><span className={`bd ${s.active ? "approved" : "hidden"}`}>{s.active ? "거래 중" : "거래 중지"}</span></td>
                  <td className="fine">{[s.contactName, s.phoneMasked, s.emailMasked].filter(Boolean).join(" · ") || "—"}</td>
                  <td className="nw">{s.items}개<div className="fine">공개 {s.approvedItems}{s.itemsWithoutCost ? ` · 매입가 없음 ${s.itemsWithoutCost}` : ""}</div></td>
                  <td className="money nw">{won(s.payableThisMonth)}</td>
                  <td className="money nw">{won(s.unsettled)}</td>
                  <td className="nw"><button className="mini sm" type="button" onClick={() => setEdit(s.id)}>보기·수정</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="fine">매입 대금 = 그 달에 고객이 받은 주문의 매입가 × 수량 − 반품(수령 후 반품으로 상품이 돌아온 건). 미정산 = 아직 월 결산 정산서에 들어가지 않은 금액.</p>
      <OrderDialog open={edit !== null} title={edit === "new" ? "새 상품 공급자" : "상품 공급자"} onClose={() => setEdit(null)}>
        {edit && (
          <SupplierForm
            id={edit === "new" ? null : edit}
            onDone={(msg) => {
              setEdit(null);
              setOk(msg);
              load();
            }}
          />
        )}
      </OrderDialog>
    </section>
  );
}

function SupplierForm({ id, onDone }: { id: string | null; onDone: (msg: string) => void }) {
  const [f, setF] = useState<Form | null>(id ? null : EMPTY);
  const [init, setInit] = useState<Form>(EMPTY);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!id) return;
    let live = true;
    api<SupplierFull>(`/api/admin/shop-suppliers/${id}`).then(
      (d) => {
        if (!live) return;
        const v = { name: d.name, bizRegNo: d.bizRegNo, contactName: d.contactName, phone: d.phone, email: d.email, bankMemo: d.bankMemo, memo: d.memo, active: d.active };
        setF(v);
        setInit(v);
      },
      (e) => live && setErr(e),
    );
    return () => {
      live = false;
    };
  }, [id]);
  if (!f) return err ? <ErrorBox error={err} /> : <p className="fine" role="status">불러오는 중…</p>;
  const set = (k: keyof Form, v: string | boolean) => setF({ ...f, [k]: v });
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!f) return;
    setBusy(true);
    setErr(null);
    try {
      if (!id) {
        await api("/api/admin/shop-suppliers", { method: "POST", json: f });
        onDone(`'${f.name}' 공급자를 등록했습니다.`);
      } else {
        const patch = Object.fromEntries(Object.entries(f).filter(([k, v]) => init[k as keyof Form] !== v));
        if (patch.active === false && init.active && !(await confirmDeactivation("supplier", id, init.name))) {
          setBusy(false);
          return;
        }
        if (Object.keys(patch).length) await api(`/api/admin/shop-suppliers/${id}`, { method: "PATCH", json: patch });
        onDone(Object.keys(patch).length ? "저장했습니다." : "바뀐 내용이 없습니다.");
      }
    } catch (e2) {
      setErr(e2);
      setBusy(false);
    }
  }
  const txt = (k: keyof Form, label: string, max: number, extra: Record<string, unknown> = {}) => (
    <label key={k}>
      {label}
      <input value={f[k] as string} maxLength={max} onChange={(e) => set(k, e.target.value)} {...extra} />
    </label>
  );
  return (
    <form className="f" onSubmit={submit}>
      {txt("name", "업체명 *", 80, { required: true })}
      {txt("bizRegNo", "사업자등록번호 (선택)", 20, { inputMode: "numeric", placeholder: "000-00-00000" })}
      {txt("contactName", "담당자", 60)}
      {txt("phone", "전화", 30, { inputMode: "tel" })}
      {txt("email", "이메일", 200, { type: "email" })}
      <label>
        정산 계좌 메모 (운영자만 봄)
        <textarea rows={2} value={f.bankMemo} maxLength={300} onChange={(e) => set("bankMemo", e.target.value)} placeholder="은행·계좌·예금주 등" />
      </label>
      <label>
        메모
        <textarea rows={3} value={f.memo} maxLength={1000} onChange={(e) => set("memo", e.target.value)} />
      </label>
      <label className="chkrow">
        <input type="checkbox" checked={f.active} onChange={(e) => set("active", e.target.checked)} />
        <span>거래 중 (끄면 새 상품에 고를 수 없고, 이 공급자에게 매입한 상품은 고객 화면에서 숨겨집니다. 이미 받은 주문·정산은 그대로이고, 다시 켜면 상품이 다시 보입니다)</span>
      </label>
      <ErrorBox error={err} />
      <button className="mini pri" type="submit" disabled={busy || !f.name.trim()}>{busy ? "저장 중…" : id ? "저장" : "등록"}</button>
    </form>
  );
}
