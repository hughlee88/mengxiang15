"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import Link from "next/link";
import type { getSellerAccount, getSupplier, listSellers, listSuppliers } from "@/server/commerce/suppliers";
import type { listItemsWithoutCost } from "@/server/commerce/purchase-bulk";
import { confirmDeactivation } from "./partner-confirm";
import { api, ApiErr } from "./api";
import { ErrorBox } from "./ErrorBox";
import { OrderDialog } from "./OrderDialog";
import { won } from "./OrderLabels";
import { withEulReul } from "@/lib/josa";

type SupplierList = Awaited<ReturnType<typeof listSuppliers>>;
type SupplierFull = Awaited<ReturnType<typeof getSupplier>>;
type SellerList = Awaited<ReturnType<typeof listSellers>>;
type SellerAccount = Awaited<ReturnType<typeof getSellerAccount>>;
type MissingList = Awaited<ReturnType<typeof listItemsWithoutCost>>;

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
  const [ok, setOk] = useState<string | null>(null);
  /** dialog: "new" = 판매자 등록, otherwise the seller user id (보기·수정) */
  const [edit, setEdit] = useState<null | "new" | string>(null);
  const load = useCallback(async () => {
    try {
      setData(await api<SellerList>("/api/admin/shop-sellers"));
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, []);
  useEffect(() => {
    const h = setTimeout(load, 0);
    return () => clearTimeout(h);
  }, [load]);
  const done = (msg: string) => {
    setEdit(null);
    setOk(msg);
    load();
  };
  return (
    <section className="asec" aria-labelledby="sp-sellers">
      <div className="row" style={{ alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <h2 id="sp-sellers" style={{ margin: 0 }}>직접 판매자</h2>
        <span style={{ flex: 1 }} />
        <button className="mini acc" type="button" onClick={() => { setOk(null); setEdit("new"); }}>＋ 판매자 등록</button>
      </div>
      <p className="fine">
        자기 상품을 직접 올려 파는 판매자입니다. &lsquo;판매자 등록&rsquo;에서 판매자 이름·로그인 이메일·처음 비밀번호·정산 계좌를 한 번에 넣습니다. 판매자는 이 계정으로
        로그인해 자기 상품을 등록하고(운영자 승인 후 공개) &lsquo;내 정산&rsquo;을 봅니다. 운영자도 &lsquo;대신 상품 등록&rsquo;으로 올릴 수 있습니다. 플랫폼 수수료율은 상품마다
        &lsquo;수수료 배분&rsquo;에서 정하고 판매자는 나머지를 받습니다 (기본: 플랫폼 10% + 부가세, QR매장 0%). 정산은 &lsquo;쇼핑·여행 정산&rsquo;의 판매자 정산서로 합니다.
        계좌 전체 번호는 운영자만 보며 열람 기록이 남고, 판매자는 끝 4자리만 봅니다.
      </p>
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      <ErrorBox error={err} />
      {!data ? (
        !err && <p className="fine" role="status">불러오는 중…</p>
      ) : data.items.length === 0 ? (
        <p className="fine">등록된 판매자가 없습니다. 오른쪽 위 &lsquo;＋ 판매자 등록&rsquo;을 누르세요.</p>
      ) : (
        <div className="tblwrap">
          <table className="tbl">
            <thead>
              <tr>
                <th scope="col">판매자</th><th scope="col">상태</th><th scope="col">상품</th><th scope="col">플랫폼 수수료</th><th scope="col">{data.month} 이행</th><th scope="col">정산 계좌</th><th scope="col">관리</th>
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
                  <td className="nw">{s.account ? <>{s.account.bankName}<div className="fine" translate="no">{s.account.bankAccountMasked}</div></> : <span className="bd hidden">미등록</span>}</td>
                  <td className="nw">
                    <button className="mini sm" type="button" onClick={() => { setOk(null); setEdit(s.id); }}>보기·수정</button>{" "}
                    <Link className="mini sm" href={`/admin/content/shop-items/new?seller=${encodeURIComponent(s.id)}`}>대신 상품 등록</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <OrderDialog open={edit !== null} title={edit === "new" ? "판매자 등록" : "판매자 정보"} onClose={() => setEdit(null)}>
        {edit === "new" ? <SellerRegisterForm onDone={done} /> : edit ? <SellerEditForm id={edit} onDone={done} /> : null}
      </OrderDialog>
    </section>
  );
}

const EMPTY_ACCOUNT = { bankName: "", bankAccount: "", accountHolder: "", bizRegNo: "" };
type AccountForm = typeof EMPTY_ACCOUNT;
const PW_RULES = "10자 이상, 영문과 숫자를 함께 (이메일 아이디는 넣을 수 없음).";

/** 정산 계좌 inputs (shared by 판매자 등록 / 판매자 정보) */
function AccountFields({ f, set }: { f: AccountForm; set: (k: keyof AccountForm, v: string) => void }) {
  const txt = (k: keyof AccountForm, label: string, max: number, extra: Record<string, unknown> = {}) => (
    <label key={k}>
      {label}
      <input value={f[k]} maxLength={max} onChange={(e) => set(k, e.target.value)} {...extra} />
    </label>
  );
  return (
    <fieldset className="f" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend className="fine" style={{ fontWeight: 600 }}>정산 계좌 (판매자에게 받은 그대로 · 판매자 정산서 지급 때 이 계좌로 보냅니다)</legend>
      {txt("bankName", "은행", 40, { placeholder: "예: 농협" })}
      {txt("bankAccount", "계좌번호", 40, { inputMode: "numeric", placeholder: "숫자와 - 만" })}
      {txt("accountHolder", "예금주", 60)}
      {txt("bizRegNo", "사업자등록번호 (선택)", 20, { inputMode: "numeric", placeholder: "000-00-00000" })}
    </fieldset>
  );
}

function SellerRegisterForm({ onDone }: { onDone: (msg: string) => void }) {
  const [v, setV] = useState({ name: "", email: "", phone: "", password: "" });
  const [acct, setAcct] = useState<AccountForm>(EMPTY_ACCOUNT);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api("/api/admin/shop-sellers", { method: "POST", json: { name: v.name, email: v.email, password: v.password, phone: v.phone.trim() || null, account: acct } });
      onDone(`판매자 ${withEulReul(`'${v.name.trim()}'`)} 등록했습니다. 로그인 이메일(${v.email.trim()})과 처음 비밀번호를 판매자에게 직접 전달하세요 (처음 로그인할 때 새 비밀번호로 바꿉니다).`);
    } catch (e2) {
      setErr(e2);
      setBusy(false);
    }
  }
  const txt = (k: keyof typeof v, label: string, max: number, extra: Record<string, unknown> = {}) => (
    <label key={k}>
      {label}
      <input value={v[k]} maxLength={max} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...extra} />
    </label>
  );
  return (
    <form className="f" onSubmit={submit} aria-label="판매자 등록">
      {txt("name", "판매자 이름 (상호 또는 성명) *", 60, { required: true })}
      {txt("email", "로그인 이메일 *", 200, { type: "email", required: true, autoComplete: "off" })}
      {txt("password", "처음 비밀번호 *", 200, { required: true, autoComplete: "new-password" })}
      <p className="fine" style={{ margin: 0 }}>비밀번호 규칙: {PW_RULES} 판매자에게 직접 전달하세요.</p>
      {txt("phone", "휴대폰 (알림용, 선택)", 30, { type: "tel", placeholder: "010-0000-0000" })}
      <AccountFields f={acct} set={(k, x) => setAcct({ ...acct, [k]: x })} />
      <ErrorBox error={err} />
      <button className="mini pri" type="submit" disabled={busy || !v.name.trim() || !v.email.trim() || !v.password}>{busy ? "등록 중…" : "등록"}</button>
    </form>
  );
}

function SellerEditForm({ id, onDone }: { id: string; onDone: (msg: string) => void }) {
  const [d, setD] = useState<SellerAccount | null>(null);
  const [v, setV] = useState({ name: "", phone: "", active: true, password: "" });
  const [acct, setAcct] = useState<AccountForm>(EMPTY_ACCOUNT);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api<SellerAccount>(`/api/admin/shop-sellers/${encodeURIComponent(id)}/account`).then(
      (x) => {
        if (!live) return;
        setD(x);
        setV({ name: x.name, phone: x.phone, active: x.status === "ACTIVE", password: "" });
        setAcct({ bankName: x.bankName, bankAccount: x.bankAccount, accountHolder: x.accountHolder, bizRegNo: x.bizRegNo });
      },
      (e) => live && setErr(e),
    );
    return () => {
      live = false;
    };
  }, [id]);
  if (!d) return err ? <ErrorBox error={err} /> : <p className="fine" role="status">불러오는 중…</p>;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!d) return;
    const user: Record<string, unknown> = {};
    if (v.name.trim() !== d.name) user.name = v.name.trim();
    if (v.phone.trim() !== d.phone) user.phone = v.phone.trim() || null;
    if (v.active !== (d.status === "ACTIVE")) user.status = v.active ? "ACTIVE" : "DISABLED";
    if (v.password) user.password = v.password;
    const acctChanged = (Object.keys(acct) as (keyof AccountForm)[]).some((k) => acct[k].trim() !== d[k]);
    if (!Object.keys(user).length && !acctChanged) return onDone("바뀐 내용이 없습니다.");
    if (user.status === "DISABLED" && !window.confirm(`'${d.name}' 판매자 계정을 사용 중지할까요? 바로 로그아웃되고 다시 켤 때까지 로그인할 수 없습니다.`)) return;
    setBusy(true);
    setErr(null);
    try {
      if (acctChanged) await api(`/api/admin/shop-sellers/${encodeURIComponent(id)}/account`, { method: "PUT", json: acct });
      if (Object.keys(user).length) await api(`/api/admin/users/${encodeURIComponent(id)}`, { method: "PATCH", json: user });
      onDone(user.password ? "저장했습니다. 새 비밀번호를 판매자에게 직접 전달하세요 (다음 로그인 때 다시 바꿉니다)." : "저장했습니다.");
    } catch (e2) {
      setErr(e2);
      setBusy(false);
    }
  }
  async function unlock() {
    setBusy(true);
    setErr(null);
    try {
      await api(`/api/admin/users/${encodeURIComponent(id)}`, { method: "PATCH", json: { unlock: true } });
      onDone("로그인 잠금을 풀었습니다.");
    } catch (e2) {
      setErr(e2);
      setBusy(false);
    }
  }
  return (
    <form className="f" onSubmit={submit} aria-label="판매자 정보">
      <p className="fine" style={{ marginTop: 0 }}>
        로그인 이메일: <span translate="no">{d.email}</span>{d.mustChangePassword ? " · 아직 처음 비밀번호를 바꾸지 않음" : ""}{d.locked ? " · 비밀번호를 여러 번 틀려 잠김" : ""}
      </p>
      <label>판매자 이름 (상호 또는 성명) *<input value={v.name} maxLength={60} required onChange={(e) => setV({ ...v, name: e.target.value })} /></label>
      <label>휴대폰 (알림용, 선택)<input type="tel" value={v.phone} maxLength={30} onChange={(e) => setV({ ...v, phone: e.target.value })} /></label>
      <label className="chkrow">
        <input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />
        <span>사용 중 (끄면 판매자가 로그인할 수 없습니다. 이미 받은 주문·정산은 그대로)</span>
      </label>
      <label>
        비밀번호 재설정 (바꿀 때만 입력)
        <input value={v.password} maxLength={200} autoComplete="new-password" onChange={(e) => setV({ ...v, password: e.target.value })} />
        <span className="fine">{PW_RULES} 판매자는 다음 로그인 때 다시 바꿉니다.</span>
      </label>
      <AccountFields f={acct} set={(k, x) => setAcct({ ...acct, [k]: x })} />
      <ErrorBox error={err} />
      <div className="acts-row">
        <button className="mini pri" type="submit" disabled={busy || !v.name.trim()}>{busy ? "저장 중…" : "저장"}</button>
        {d.locked && <button className="mini" type="button" disabled={busy} onClick={unlock}>로그인 잠금 풀기</button>}
      </div>
    </form>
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
        <button className="mini acc" type="button" onClick={() => setEdit("new")}>＋ 상품 공급자 등록</button>
      </div>
      <p className="fine">
        플랫폼이 상품을 사 와서 파는 업체입니다 (로그인 계정 없음). 쇼핑 상품 편집에서 &lsquo;플랫폼 매입 상품&rsquo;을 고르고 공급자·매입가를 넣으면, 고객이 받은 달에
        매입가 × 수량이 이 공급자에게 줄 돈으로 잡히고 월 결산 때 공급자 정산서가 만들어집니다. 매입 대금은 판매자와 같이 익월 {data?.payoutDueDay ?? "—"}일까지 지급합니다.
        연락처·사업자번호·계좌 메모는 운영자만 보며, 열람 기록이 남습니다.
      </p>
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      <ErrorBox error={err} />
      {data && (
        <p className="note">
          플랫폼 자체 재고 상품 {data.platformItems.ownStock}개 · 공급자·매입가가 없는 플랫폼 상품 {data.platformItems.withoutPurchaseInfo}개
          {data.platformItems.withoutPurchaseInfo > 0 && <> (아래 &lsquo;매입가 일괄 입력&rsquo;에서 한 번에 넣을 수 있습니다)</>}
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
                <th scope="col">지난달 매입<div className="fine">{data.lastMonth}</div></th><th scope="col">이번 달 매입<div className="fine">{data.month}</div></th>
                <th scope="col">미정산</th><th scope="col">관리</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((s) => (
                <tr key={s.id}>
                  <td>{s.name}{s.hasBizRegNo ? <div className="fine">사업자번호 있음</div> : null}</td>
                  <td className="nw"><span className={`bd ${s.active ? "approved" : "hidden"}`}>{s.active ? "거래 중" : "거래 중지"}</span></td>
                  <td className="fine">{[s.contactName, s.phoneMasked, s.emailMasked].filter(Boolean).join(" · ") || "—"}</td>
                  <td className="nw">{s.items}개<div className="fine">공개 {s.approvedItems}{s.itemsWithoutCost ? ` · 매입가 없음 ${s.itemsWithoutCost}` : ""}</div></td>
                  <td className="money nw">{won(s.payableLastMonth)}</td>
                  <td className="money nw">{won(s.payableThisMonth)}</td>
                  <td className="money nw">{won(s.unsettled)}</td>
                  <td className="nw"><button className="mini sm" type="button" onClick={() => setEdit(s.id)}>보기·수정</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="fine">
        매입 = 그 달(한국 시간)에 고객이 받은 주문의 매입가 × 수량 − 반품(수령 후 반품으로 상품이 돌아온 건). 미정산 = 아직 월 결산 정산서에 들어가지 않은 금액.
        지급 기한은 익월 {data?.payoutDueDay ?? "—"}일까지입니다.
      </p>
      <BulkCostPanel
        onSaved={(n) => {
          setOk(`매입가 ${n}건을 저장했습니다.`);
          load();
        }}
      />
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

interface BulkRow { source: "" | "SUPPLIER" | "OWN_STOCK"; supplierId: string; cost: string }
const CAT_KO: Record<string, string> = { luxury: "명품", living: "생활용품", beauty: "화장품·건강보조식품", special: "SPECIAL OFFER" };
const ITEM_STATUS_KO: Record<string, string> = { draft: "작성 중", pending: "승인 대기", approved: "공개", hidden: "숨김" };

/**
 * 매입가 일괄 입력 (owner decision 2026-12-10): platform items without 매입처·매입가. Only filled rows are sent; the
 * server saves all or nothing (400 BULK_INVALID → per-row messages shown next to the rows).
 */
function BulkCostPanel({ onSaved }: { onSaved: (n: number) => void }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<MissingList | null>(null);
  const [rows, setRows] = useState<Record<string, BulkRow>>({});
  const [rowErr, setRowErr] = useState<Record<string, string>>({});
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setData(await api<MissingList>("/api/admin/shop-suppliers/purchase-costs"));
      setRows({});
      setRowErr({});
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, []);
  useEffect(() => {
    if (!open) return;
    const h = setTimeout(load, 0);
    return () => clearTimeout(h);
  }, [open, load]);
  const row = (id: string): BulkRow => rows[id] ?? { source: "", supplierId: "", cost: "" };
  const set = (id: string, patch: Partial<BulkRow>) => setRows({ ...rows, [id]: { ...row(id), ...patch } });
  const filled = data ? data.items.filter((i) => row(i.id).source || row(i.id).cost) : [];

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!data) return;
    setErr(null);
    const local: Record<string, string> = {};
    const payload = filled.map((i) => {
      const r = row(i.id);
      if (!r.source) local[i.id] = "매입처를 고르세요.";
      else if (r.source === "SUPPLIER" && !r.supplierId) local[i.id] = "공급자를 고르세요.";
      else if (!/^\d{1,13}$/.test(r.cost)) local[i.id] = "매입가를 0 이상의 정수(원)로 입력하세요.";
      return { itemId: i.id, purchaseSource: r.source, shopSupplierId: r.source === "SUPPLIER" ? r.supplierId : null, unitCost: Number(r.cost), updatedAt: i.updatedAt };
    });
    setRowErr(local);
    if (!payload.length) return setErr(new Error("입력한 행이 없습니다."));
    if (Object.keys(local).length) return setErr(new Error("표시된 행을 고친 뒤 다시 저장하세요. (아무것도 저장하지 않았습니다)"));
    setBusy(true);
    try {
      const r = await api<{ saved: number }>("/api/admin/shop-suppliers/purchase-costs", { method: "POST", json: { rows: payload } });
      onSaved(r.saved);
      await load();
    } catch (e2) {
      const det = e2 instanceof ApiErr ? (e2.details as { rows?: { itemId: string; message: string }[] } | undefined) : undefined;
      if (det?.rows) setRowErr(Object.fromEntries(det.rows.map((x) => [x.itemId, x.message])));
      setErr(e2);
    }
    setBusy(false);
  }

  return (
    <section className="asec" aria-labelledby="sp-bulk">
      <div className="row" style={{ alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <h3 id="sp-bulk" style={{ margin: 0 }}>매입가 일괄 입력 (&lsquo;매입가 미입력&rsquo; 플랫폼 상품)</h3>
        <span style={{ flex: 1 }} />
        <button className="mini" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "닫기" : "열기"}</button>
      </div>
      {open && (
        <>
          <p className="fine">
            매입처(공급자 또는 플랫폼 자체 재고)와 1개당 매입가를 넣은 행만 저장합니다. 한 행이라도 문제가 있으면 아무것도 저장하지 않고 문제 행을 표시합니다.
            이미 들어온 주문의 매입가는 바뀌지 않습니다 (주문 때 고정). 저장 기록이 남습니다.
          </p>
          <ErrorBox error={err} />
          {!data ? (
            !err && <p className="fine" role="status">불러오는 중…</p>
          ) : data.items.length === 0 ? (
            <p className="fine">매입가가 없는 플랫폼 상품이 없습니다.</p>
          ) : (
            <form onSubmit={save}>
              <div className="tblwrap">
                <table className="tbl">
                  <thead>
                    <tr><th scope="col">상품</th><th scope="col">판매가</th><th scope="col">매입처</th><th scope="col">매입가 (원, 1개당)</th><th scope="col">매출이익</th></tr>
                  </thead>
                  <tbody>
                    {data.items.map((i) => {
                      const r = row(i.id);
                      const cost = /^\d{1,13}$/.test(r.cost) ? Number(r.cost) : null;
                      const margin = cost === null ? null : i.price - cost;
                      const label = i.title || i.id;
                      return (
                        <tr key={i.id}>
                          <td>
                            <Link className="rowlink" href={`/admin/content/shop-items/${i.id}`}>{label}</Link>
                            <div className="fine">{CAT_KO[i.cat] ?? i.cat} · {ITEM_STATUS_KO[i.status] ?? i.status}</div>
                            {rowErr[i.id] && <div className="missing" role="alert">{rowErr[i.id]}</div>}
                          </td>
                          <td className="money nw">{won(i.price)}</td>
                          <td>
                            <label>
                              <span className="sr-only">{label} 매입처</span>
                              <select
                                value={r.source === "SUPPLIER" ? `S:${r.supplierId}` : r.source}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  if (v.startsWith("S:")) set(i.id, { source: "SUPPLIER", supplierId: v.slice(2) });
                                  else set(i.id, { source: v as BulkRow["source"], supplierId: "" });
                                }}
                              >
                                <option value="">선택 안 함</option>
                                <option value="OWN_STOCK">플랫폼 자체 재고 (공급자 없음)</option>
                                {data.suppliers.filter((x) => x.active).map((x) => <option key={x.id} value={`S:${x.id}`}>{x.name}</option>)}
                              </select>
                            </label>
                          </td>
                          <td>
                            <label>
                              <span className="sr-only">{label} 매입가</span>
                              <input inputMode="numeric" className="money" value={r.cost} onChange={(e) => set(i.id, { cost: e.target.value.replace(/[^0-9]/g, "") })} style={{ width: 120 }} />
                            </label>
                          </td>
                          <td className="money nw" style={margin !== null && margin < 0 ? { color: "var(--errInk)" } : undefined}>
                            {margin === null ? "—" : <>{won(margin)}{margin < 0 ? <div className="fine">역마진</div> : null}</>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="acts-row" style={{ marginTop: 8 }}>
                <button className="mini pri" type="submit" disabled={busy || filled.length === 0}>{busy ? "저장 중…" : `입력한 ${filled.length}건 저장`}</button>
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}
