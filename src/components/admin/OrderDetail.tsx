"use client";

import { withRo } from "@/lib/josa";
import { warnText } from "./warnings";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import type { adminOrderView, refundQuote } from "@/server/commerce/orders";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { fmtDateKst, fmtDateTime } from "./labels";
import { OrderDialog } from "./OrderDialog";
import {
  CATEGORY_KO, ORDER_KIND_KO, ORDER_STATUS_BD, ORDER_STATUS_KO, PAY_METHODS, PAY_METHOD_KO, PAYOUT_STATUS_KO, RULE_CODE_KO, SELLER_TYPE_KO, SPLIT_KIND_KO,
  kstLocalInput, kstLocalToIso, kstToday, parseWon, refundBpKo, refundPolicyLines, won, type RefundPolicyView,
} from "./OrderLabels";

export type OrderView = Awaited<ReturnType<typeof adminOrderView>>;
type Quote = Awaited<ReturnType<typeof refundQuote>>;
type Dlg = null | "pay" | "fulfil" | "noshow" | "close" | "cancel";


/** 주문 상세: 결제 확인 · 이행 완료 · 종료 · 취소/환불(규정 계산 → 운영자 예외) · 배분(ORIGINAL/ADJUSTMENT) · 환불 이력. */
export function OrderDetail({ id }: { id: string }) {
  const [o, setO] = useState<OrderView | null>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  const [dlg, setDlg] = useState<Dlg>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [notice, setNotice] = useState<string[]>([]);

  const load = useCallback(async () => {
    try {
      setO(await api<OrderView>(`/api/admin/orders/${id}`));
      setLoadErr(null);
    } catch (e) {
      setLoadErr(e);
    }
  }, [id]);

  useEffect(() => {
    const h = setTimeout(() => {
      load();
      const sp = new URLSearchParams(window.location.search);
      const w = (sp.get("w") ?? "").split(",").filter(Boolean).map((x) => warnText(x));
      if (sp.get("created")) setOk("주문을 만들었습니다. 고객 결제를 확인하면 '결제 확인'을 누르세요.");
      setNotice(w);
    }, 0);
    return () => clearTimeout(h);
  }, [load]);

  const done = useCallback(
    (msg: string, next?: OrderView) => {
      setDlg(null);
      setOk(msg);
      if (next) setO(next);
      else load();
    },
    [load],
  );
  const closeDlg = useCallback(() => setDlg(null), []);

  if (loadErr) return <ErrorBox error={loadErr} />;
  if (!o) return <p className="fine" role="status">불러오는 중…</p>;

  const shop = o.kind === "SHOP";
  const policy = o.refundPolicy as unknown as (RefundPolicyView & { effectiveFrom?: string; settingId?: string }) | null;
  const cancellableState = ["PENDING_PAYMENT", "PAID", "FULFILLED", "CLOSED"].includes(o.status);
  // server re-checks: PAID travel order whose service date (KST) has passed
  const noShowEligible = o.kind === "TRAVEL" && o.status === "PAID" && !!o.serviceDate && o.serviceDate < kstToday();
  const noShow = o.fulfilmentType === "NO_SHOW";

  return (
    <>
      <p><Link href="/admin/orders">← 주문 목록</Link></p>
      <div className="row" style={{ alignItems: "flex-start" }}>
        <div>
          <h1 style={{ fontSize: 20, margin: "0 0 4px" }}>
            {o.orderNo} <span className={`bd ${ORDER_STATUS_BD[o.status] ?? ""}`}>{ORDER_STATUS_KO[o.status] ?? o.status}</span>
            {noShow && <> <span className="bd">노쇼</span></>}
          </h1>
          <div><b>{o.itemTitle || "(제목 없음)"}</b> <span className="fine">· {ORDER_KIND_KO[o.kind]} · {CATEGORY_KO[o.category] ?? o.category}</span></div>
          <div className="fine">
            공급자 {o.sellerType === "PLATFORM" ? SELLER_TYPE_KO.PLATFORM : `${SELLER_TYPE_KO[o.sellerType]} ${o.sellerName ?? o.sellerId}`} · 귀속 매장 {o.storeName ?? "없음"}
            {o.inquiryId && <> · <Link href={`/admin/inquiries/${o.inquiryId}`}>문의 보기</Link></>} · 생성 {fmtDateTime(o.createdAt)}
          </div>
        </div>
        <div className="acts-row">
          {o.status === "PENDING_PAYMENT" && <button className="mini pri" onClick={() => setDlg("pay")}>결제 확인</button>}
          {o.status === "PAID" && <button className="mini pri" onClick={() => setDlg("fulfil")}>{shop ? "고객 수령 처리" : "이용 완료 처리"}</button>}
          {noShowEligible && <button className="mini" onClick={() => setDlg("noshow")}>노쇼 처리</button>}
          {o.status === "FULFILLED" && <button className="mini" onClick={() => setDlg("close")}>주문 종료</button>}
          {cancellableState && (
            <button className="mini acc" onClick={() => setDlg("cancel")}>{o.status === "PENDING_PAYMENT" ? "주문 취소" : "취소 · 환불"}</button>
          )}
        </div>
      </div>

      {ok && <p className="msg-ok" role="status">{ok}</p>}
      {notice.map((n) => <p key={n} className="warn" style={{ margin: "8px 0" }}>{n}</p>)}

      <div className="side" style={{ marginTop: 12 }}>
        <section className="asec" aria-labelledby="o-sum">
          <h2 id="o-sum">주문 내용</h2>
          <dl className="kv">
            <dt>수량 · 단가</dt><dd>{o.qty} × {won(o.unitPrice)}</dd>
            <dt>주문 금액</dt><dd><b className="money">{won(o.amount)}</b></dd>
            {o.priceNote && (<><dt>가격 조정 사유</dt><dd>{o.priceNote}</dd></>)}
            {o.serviceDate && (<><dt>이용일</dt><dd>{o.serviceDate}</dd></>)}
            <dt>결제</dt>
            <dd>
              {o.payment ? (
                <>
                  {won(o.payment.amount)} · {PAY_METHOD_KO[o.payment.method ?? ""] ?? o.payment.method} · {fmtDateTime(o.payment.paidAt)}
                  {o.payment.reference ? <div className="fine">참조 {o.payment.reference}</div> : null}
                  <div className="fine">확인 {fmtDateTime(o.payment.confirmedAt)}</div>
                </>
              ) : <span className="fine">결제 확인 전</span>}
            </dd>
            <dt>{shop ? "고객 수령" : "이용 완료"}</dt>
            <dd>
              {o.fulfilledAt ? (noShow ? <>노쇼 (환불 없음) · 처리 {fmtDateTime(o.fulfilledAt)}</> : fmtDateTime(o.fulfilledAt)) : <span className="fine">아직</span>}
              {o.fulfilmentNote ? <div className="fine">{o.fulfilmentNote}</div> : null}
            </dd>
            {o.closedAt && (<><dt>종료</dt><dd>{fmtDateTime(o.closedAt)}</dd></>)}
            {o.cancelledAt && (<><dt>취소</dt><dd>{fmtDateTime(o.cancelledAt)}{o.cancelReason ? ` · ${o.cancelReason}` : ""}</dd></>)}
            <dt>환불 합계</dt><dd className="money">{won(o.refundAmount)}</dd>
            <dt>정산 대상 금액</dt><dd className="money">{won(o.retainedAmount)} <span className="fine">(결제 − 환불)</span></dd>
            <dt>정산 월</dt>
            <dd>{o.settleMonth ?? <span className="fine">미정 — {o.status === "PAID" ? "이행(수령·이용 완료)된 달로 정해집니다" : "이행 후 정해집니다"}</span>}</dd>
            <dt>수수료 배분</dt><dd className="fine">버전 {o.feeSplit.version ?? "—"} (주문 시점 고정) · 부가세 {o.feeSplit.vatBp !== null ? `${o.feeSplit.vatBp / 100}%` : "—"} 별도</dd>
            {shop && o.stockDeducted > 0 && (<><dt>재고 차감</dt><dd>{o.stockDeducted}개</dd></>)}
            {o.memo && (<><dt>메모</dt><dd className="pre">{o.memo}</dd></>)}
          </dl>
        </section>

        <section className="asec" aria-labelledby="o-pol">
          <h2 id="o-pol">적용되는 환불 규정</h2>
          <p className="fine" style={{ marginTop: 0 }}>
            주문을 만든 시점의 규정을 이 주문에 고정해 둡니다{policy?.effectiveFrom ? ` (${fmtDateKst(policy.effectiveFrom)} 시행 규정)` : ""}. 이후 설정을 바꿔도 이 주문에는 적용되지 않습니다.
          </p>
          <ul className="hist">{refundPolicyLines(policy).map((l) => <li key={l}>{l}</li>)}</ul>
          <h3>배분 (현재 합계)</h3>
          <div className="tblwrap">
            <table className="tbl">
              <thead><tr><th scope="col">당사자</th><th scope="col">받는 계정</th><th scope="col">금액</th><th scope="col">부가세</th></tr></thead>
              <tbody>
                {o.lines.map((l) => (
                  <tr key={`${l.sort}-${l.isSupplierRemainder}`}>
                    <td>{partyLabel(o, l)}</td>
                    <td className="fine">{l.accountKind ? (o.splits.find((s) => s.accountId === l.accountId)?.accountName ?? l.accountId) : "플랫폼"}</td>
                    <td className="money nw">{won(l.amount)}</td>
                    <td className="money nw">{won(l.vatAmount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {o.purchase && <PurchaseSection p={o.purchase} />}

      <section className="asec" aria-labelledby="o-spl">
        <h2 id="o-spl">배분 기록 (최초 · 환불 조정)</h2>
        <p className="fine" style={{ marginTop: 0 }}>최초 배분은 이행(수령·이용 완료) 때 정산 월이 정해집니다. 이행 후 환불은 환불한 달(이미 결산한 달이면 다음 달)에 음수로 조정합니다.</p>
        <div className="tblwrap">
          <table className="tbl">
            <thead>
              <tr><th scope="col">구분</th><th scope="col">정산 월</th><th scope="col">당사자</th><th scope="col">받는 계정</th><th scope="col">방식</th><th scope="col">기준액</th><th scope="col">금액</th><th scope="col">부가세</th><th scope="col">지급</th></tr>
            </thead>
            <tbody>
              {o.splits.map((s) => (
                <tr key={s.id}>
                  <td className="nw">{SPLIT_KIND_KO[s.kind] ?? s.kind}</td>
                  <td className="nw">{s.month ?? <span className="fine">미정</span>}</td>
                  <td>{partyLabel(o, s)}</td>
                  <td className="fine">{s.accountName ?? (s.accountId ? s.accountId : s.note === "UNRESOLVED_TO_PLATFORM" ? "받을 사람 없음 → 플랫폼" : "플랫폼")}</td>
                  <td className="fine nw">{s.mode === "PCT" ? "%" : s.mode === "FIXED" ? "정액" : s.mode}</td>
                  <td className="money nw">{won(s.base)}</td>
                  <td className="money nw">{won(s.amount)}</td>
                  <td className="money nw">{won(s.vatAmount)}</td>
                  <td className="fine nw">{s.payout ? `${PAYOUT_STATUS_KO[s.payout.status] ?? s.payout.status} (${s.payout.month})` : s.settlementId ? "정산서 포함" : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="asec" aria-labelledby="o-ref">
        <h2 id="o-ref">환불 · 취소 이력</h2>
        {o.refunds.length === 0 ? (
          <p className="fine">없음</p>
        ) : (
          <div className="tblwrap">
            <table className="tbl">
              <thead><tr><th scope="col">요청</th><th scope="col">규정</th><th scope="col">환불</th><th scope="col">규정 계산액</th><th scope="col">남은 금액</th><th scope="col">방법</th><th scope="col">사유</th></tr></thead>
              <tbody>
                {o.refunds.map((r) => (
                  <tr key={r.id}>
                    <td className="fine nw">{fmtDateTime(r.requestedAt)}{r.refundedAt ? <div>환불 {fmtDateTime(r.refundedAt)}</div> : null}</td>
                    <td>{RULE_CODE_KO[r.ruleCode] ?? r.ruleCode}{r.unopened !== null ? <div className="fine">{r.unopened ? "미개봉" : "개봉"}</div> : null}</td>
                    <td className="money nw">{won(r.amount)}</td>
                    <td className="money nw">{won(r.computedAmount)}</td>
                    <td className="money nw">{won(r.retainedAfter)}</td>
                    <td className="fine">{r.method ? PAY_METHOD_KO[r.method] ?? r.method : "—"}{r.reference ? ` · ${r.reference}` : ""}{r.restockedQty ? ` · 재고 +${r.restockedQty}` : ""}</td>
                    <td className="fine">{r.reason}{r.overrideReason ? <div>예외 사유: {r.overrideReason}</div> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <OrderDialog open={dlg === "pay"} title="결제 확인" onClose={closeDlg}>
        <PayForm o={o} onDone={(n) => done("결제를 확인했습니다. 이행(수령·이용 완료) 전까지 대금은 플랫폼이 보관합니다.", n)} />
      </OrderDialog>
      <OrderDialog open={dlg === "fulfil"} title={shop ? "고객 수령 처리" : "이용 완료 처리"} onClose={closeDlg}>
        <FulfilForm o={o} onDone={(n) => done(`${withRo(shop ? "수령" : "이용 완료")} 처리했습니다. 정산 월 ${n.settleMonth ?? ""}`, n)} />
      </OrderDialog>
      <OrderDialog open={dlg === "noshow"} title="노쇼 처리" onClose={closeDlg}>
        <NoShowForm o={o} onDone={(n) => done(`노쇼로 처리했습니다 (환불 없음). 정산 월 ${n.settleMonth ?? ""}`, n)} />
      </OrderDialog>
      <OrderDialog open={dlg === "close"} title="주문 종료" onClose={closeDlg}>
        <CloseForm o={o} onDone={(n) => done("주문을 종료했습니다.", n)} />
      </OrderDialog>
      <OrderDialog open={dlg === "cancel"} title={o.status === "PENDING_PAYMENT" ? "주문 취소" : "취소 · 환불"} onClose={closeDlg}>
        <CancelForm o={o} policy={policy} onDone={(n) => done("취소·환불을 기록했습니다.", n)} />
      </OrderDialog>
    </>
  );
}

function PayForm({ o, onDone }: { o: OrderView; onDone: (o: OrderView) => void }) {
  const [method, setMethod] = useState<string>("TRANSFER");
  const [amount, setAmount] = useState(String(o.amount));
  const [paidAt, setPaidAt] = useState(() => kstLocalInput());
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const amt = parseWon(amount);
  const mismatch = amt !== null && amt !== o.amount;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (amt === null || mismatch) return;
    setBusy(true);
    setErr(null);
    try {
      onDone(await api<OrderView>(`/api/admin/orders/${o.id}/confirm-payment`, { method: "POST", json: { method, amount: amt, paidAt: kstLocalToIso(paidAt), ...(reference.trim() ? { reference: reference.trim() } : {}) } }));
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="f" onSubmit={submit}>
      <p className="fine" style={{ margin: 0 }}>주문 금액 {won(o.amount)} — 받은 금액이 주문 금액과 같아야 합니다 (부분 결제 없음).{o.kind === "SHOP" ? " 확인하면 재고가 차감됩니다." : ""}</p>
      <label>
        결제 방법 *
        <select value={method} onChange={(e) => setMethod(e.target.value)}>{PAY_METHODS.map((m) => <option key={m} value={m}>{PAY_METHOD_KO[m]}</option>)}</select>
      </label>
      <label>
        받은 금액 (원) *
        <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={mismatch || undefined} aria-describedby="pay-amt" required />
        <span id="pay-amt" className={mismatch ? "fine bad" : "fine"}>{mismatch ? `주문 금액(${won(o.amount)})과 다릅니다.` : "주문 금액과 같아야 합니다."}</span>
      </label>
      <label>
        결제 시각 (한국 시간) *
        <input type="datetime-local" value={paidAt} max={kstLocalInput()} onChange={(e) => setPaidAt(e.target.value)} required />
      </label>
      <label>
        참조 (이체 메모·거래번호, 선택)
        <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={200} />
      </label>
      <ErrorBox error={err} />
      <button className="mini pri" type="submit" disabled={busy || amt === null || mismatch}>{busy ? "처리 중…" : "결제 확인"}</button>
    </form>
  );
}

function FulfilForm({ o, onDone }: { o: OrderView; onDone: (o: OrderView) => void }) {
  const [at, setAt] = useState(() => kstLocalInput());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const shop = o.kind === "SHOP";
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      onDone(await api<OrderView>(`/api/admin/orders/${o.id}/fulfil`, { method: "POST", json: { fulfilledAt: kstLocalToIso(at) } }));
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="f" onSubmit={submit}>
      <p className="fine" style={{ margin: 0 }}>
        {shop ? "고객이 상품을 받은 시각입니다. 이 날(한국 시간)이 '수령 당일 미개봉 반품' 판단 기준이 됩니다." : "여행 서비스를 마친 시각입니다."} 이 시각의 달(이미 결산했으면 다음 달)이 정산 월이 됩니다.
      </p>
      <label>
        {shop ? "수령 시각" : "이용 완료 시각"} (한국 시간) *
        <input type="datetime-local" value={at} max={kstLocalInput()} onChange={(e) => setAt(e.target.value)} required />
      </label>
      <ErrorBox error={err} />
      <button className="mini pri" type="submit" disabled={busy}>{busy ? "처리 중…" : shop ? "수령 처리" : "이용 완료 처리"}</button>
    </form>
  );
}

function NoShowForm({ o, onDone }: { o: OrderView; onDone: (o: OrderView) => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      onDone(await api<OrderView>(`/api/admin/orders/${o.id}/no-show`, { method: "POST", json: note.trim() ? { note: note.trim() } : {} }));
    } catch (e2) {
      setErr(e2);
      setBusy(false);
    }
  }
  return (
    <form className="f" onSubmit={submit}>
      <p style={{ margin: 0 }}><b>환불 없음 · 이용일이 속한 달 정산</b></p>
      <p className="fine" style={{ margin: 0 }}>
        고객이 이용일({o.serviceDate})에 나타나지 않은 주문입니다. 규정상 환불하지 않으며 결제 금액 {won(o.amount)}은 여행사 매출로 정산합니다.
        정산 월은 처리한 달이 아니라 이용일이 속한 달({o.serviceDate?.slice(0, 7)})이며, 그 달을 이미 결산했으면 다음 달로 넘어갑니다.
        이후 예외 환불은 「취소 · 환불」의 운영자 예외로만 할 수 있습니다.
      </p>
      <label>
        메모 (선택)
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      </label>
      <ErrorBox error={err} />
      <button className="mini pri" type="submit" disabled={busy}>{busy ? "처리 중…" : "노쇼 처리 확인"}</button>
    </form>
  );
}

/** 당사자 label of a split line; the remainder of a platform-sold order is the platform's own sale (display only) */
function partyLabel(o: OrderView, l: { partyName: string; isSupplierRemainder: boolean }) {
  if (l.isSupplierRemainder && o.sellerType === "PLATFORM") return "플랫폼 직접 판매 매출";
  return <>{l.partyName}{l.isSupplierRemainder ? <span className="fine"> (나머지)</span> : null}</>;
}

function CloseForm({ o, onDone }: { o: OrderView; onDone: (o: OrderView) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  return (
    <div className="f">
      <p style={{ margin: 0 }}>종료하면 이후 취소·환불은 운영자 예외 처리로만 할 수 있습니다.</p>
      <ErrorBox error={err} />
      <button
        className="mini pri"
        disabled={busy}
        onClick={async () => {
          if (!window.confirm(`주문 ${o.orderNo} (정산 대상 ${won(o.retainedAmount)}, 정산 월 ${o.settleMonth ?? "미정"})을 종료합니다. 종료 후 취소·환불은 운영자 예외 처리로만 할 수 있습니다. 계속할까요?`)) return;
          setBusy(true);
          try {
            onDone(await api<OrderView>(`/api/admin/orders/${o.id}/close`, { method: "POST" }));
          } catch (e) {
            setErr(e);
            setBusy(false);
          }
        }}
      >
        주문 종료
      </button>
    </div>
  );
}

function CancelForm({ o, policy, onDone }: { o: OrderView; policy: RefundPolicyView | null; onDone: (o: OrderView) => void }) {
  const paid = o.status !== "PENDING_PAYMENT";
  const shopReceived = o.kind === "SHOP" && !!o.fulfilledAt;
  const [requestedAt, setRequestedAt] = useState(() => kstLocalInput());
  const [unopened, setUnopened] = useState(false);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteErr, setQuoteErr] = useState<unknown>(null);
  const [reason, setReason] = useState("");
  const [method, setMethod] = useState<string>(o.payment?.method ?? "TRANSFER");
  const [refundedAt, setRefundedAt] = useState(() => kstLocalInput());
  const [reference, setReference] = useState("");
  const [override, setOverride] = useState(false);
  const [ovAmount, setOvAmount] = useState("");
  const [ovReason, setOvReason] = useState("");
  const [restock, setRestock] = useState<"" | "yes" | "no">("");
  const [returned, setReturned] = useState<"" | "yes" | "no">("");
  const supplierCost = !!o.purchase && o.purchase.unitCost !== null && !!o.fulfilledAt;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);

  useEffect(() => {
    let live = true;
    const body: Record<string, unknown> = { requestedAt: kstLocalToIso(requestedAt) };
    if (shopReceived) body.unopened = unopened;
    api<Quote>(`/api/admin/orders/${o.id}/refund-quote`, { method: "POST", json: body }).then(
      (q) => {
        if (!live) return;
        setQuote(q);
        setQuoteErr(null);
      },
      (e) => live && setQuoteErr(e),
    );
    return () => {
      live = false;
    };
  }, [o.id, requestedAt, unopened, shopReceived]);

  const ov = override ? parseWon(ovAmount) : null;
  const refund = override ? ov : (quote?.refundAmount ?? null);
  const needMethod = paid && (refund ?? 0) > 0;
  const blocked = paid && !override && (!quote || !quote.cancellable || quote.unopenedRequired);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!reason.trim()) return;
    const body: Record<string, unknown> = { reason: reason.trim(), requestedAt: kstLocalToIso(requestedAt) };
    if (shopReceived) body.unopened = unopened;
    if (needMethod) body.refund = { method, refundedAt: kstLocalToIso(refundedAt), ...(reference.trim() ? { reference: reference.trim() } : {}) };
    if (override) body.override = { refundAmount: ov, reason: ovReason.trim() };
    if (restock) body.restock = restock === "yes";
    if (supplierCost && returned) body.itemReturned = returned === "yes";
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ order: OrderView }>(`/api/admin/orders/${o.id}/cancel`, { method: "POST", json: body });
      onDone(r.order);
    } catch (e2) {
      setErr(e2);
      setBusy(false);
    }
  }

  const ev = quote?.evaluation as { note?: string; daysBefore?: number } | undefined;
  return (
    <form className="f" onSubmit={submit}>
      {paid && (
        <details>
          <summary className="fine" style={{ minHeight: 44, display: "flex", alignItems: "center" }}>이 주문의 환불 규정 보기</summary>
          <ul className="hist fine">{refundPolicyLines(policy).map((l) => <li key={l}>{l}</li>)}</ul>
        </details>
      )}
      <label>
        고객이 취소를 요청한 시각 (한국 시간) *
        <input type="datetime-local" value={requestedAt} max={kstLocalInput()} onChange={(e) => setRequestedAt(e.target.value)} required />
      </label>
      {shopReceived && (
        <label className="chkrow">
          <input type="checkbox" checked={unopened} onChange={(e) => setUnopened(e.target.checked)} />
          <span>반품 상품이 <b>미개봉</b>임을 확인했습니다 (수령 당일 미개봉만 전액 환불)</span>
        </label>
      )}
      <div className="cm-quote" aria-live="polite">
        {quoteErr ? (
          <ErrorBox error={quoteErr} />
        ) : !quote ? (
          <span className="fine">환불 금액 계산 중…</span>
        ) : !quote.paid ? (
          <span>결제 전 주문입니다. 환불할 금액 없이 취소됩니다.</span>
        ) : (
          <>
            <b>{RULE_CODE_KO[quote.ruleCode] ?? quote.ruleCode}: {quote.cancellable ? refundBpKo(quote.refundBp) : "취소 불가"}</b>
            <div>{ev?.note}</div>
            <div className="money">결제 {won(quote.paidAmount)} · 기존 환불 {won(quote.refundedSoFar)} · <b>이번 환불 {won(quote.refundAmount)}</b> · 남는 금액 {won(quote.retainedAfter)}</div>
            {shopReceived && <div className="fine">미개봉 체크: {unopened ? "미개봉으로 계산" : "개봉(또는 미확인)으로 계산"}</div>}
            {!quote.cancellable && (
              <div className="fine bad">
                규정상 취소할 수 없습니다 (NOT_CANCELLABLE). 꼭 취소해야 하면 아래 &lsquo;운영자 예외 처리&rsquo;를 켜고 환불 금액과 사유를 입력하세요. 예외 처리는 기록에 남습니다.
              </div>
            )}
          </>
        )}
      </div>
      {paid && (
        <label className="chkrow">
          <input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} />
          <span>운영자 예외 처리 (규정과 다른 금액으로 환불)</span>
        </label>
      )}
      {override && (
        <div className="two">
          <label>
            환불 금액 (원) *
            <input inputMode="numeric" value={ovAmount} onChange={(e) => setOvAmount(e.target.value)} required placeholder={`최대 ${o.retainedAmount}`} />
          </label>
          <label>
            예외 사유 *
            <input value={ovReason} onChange={(e) => setOvReason(e.target.value)} maxLength={500} required />
          </label>
        </div>
      )}
      <label>
        취소 사유 *
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required placeholder="예: 고객 일정 변경" />
      </label>
      {needMethod && (
        <div className="two">
          <label>
            환불 방법 *
            <select value={method} onChange={(e) => setMethod(e.target.value)}>{PAY_METHODS.map((m) => <option key={m} value={m}>{PAY_METHOD_KO[m]}</option>)}</select>
          </label>
          <label>
            환불 시각 *
            <input type="datetime-local" value={refundedAt} max={kstLocalInput()} onChange={(e) => setRefundedAt(e.target.value)} required />
          </label>
          <label>
            참조 (선택)
            <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={200} />
          </label>
        </div>
      )}
      {o.kind === "SHOP" && o.stockDeducted > 0 && (
        <label>
          재고
          <select value={restock} onChange={(e) => setRestock(e.target.value as "" | "yes" | "no")}>
            <option value="">기본 (수령 전·당일 미개봉 반품이면 되돌림)</option>
            <option value="yes">재고 {o.stockDeducted}개 되돌림</option>
            <option value="no">되돌리지 않음</option>
          </select>
        </label>
      )}
      {supplierCost && (
        <label>
          상품이 돌아왔나요? (매입가 정산)
          <select value={returned} onChange={(e) => setReturned(e.target.value as "" | "yes" | "no")}>
            <option value="">기본 (당일 미개봉 반품이거나 재고를 되돌리면 돌아온 것으로 봄)</option>
            <option value="yes">돌아옴 — 공급자 매입 대금을 이번 달에 차감</option>
            <option value="no">안 돌아옴 — 공급자 매입 대금은 그대로</option>
          </select>
        </label>
      )}
      <ErrorBox error={err} />
      <button className="mini acc" type="submit" disabled={busy || blocked || !reason.trim() || (override && (ov === null || !ovReason.trim()))}>
        {busy ? "처리 중…" : paid ? `취소하고 ${won(refund ?? 0)} 환불 기록` : "주문 취소"}
      </button>
    </form>
  );
}

const SOURCE_KO: Record<string, string> = { SUPPLIER: "상품 공급자에게 매입", OWN_STOCK: "플랫폼 자체 재고" };

/** 플랫폼 매입 상품 (ADMIN): frozen cost / supplier, recognised cost rows, margin */
function PurchaseSection({ p }: { p: NonNullable<OrderView["purchase"]> }) {
  return (
    <section className="asec" aria-labelledby="o-pur">
      <h2 id="o-pur">매입 · 매출이익 <span className="lock">운영자 전용</span></h2>
      {p.flag ? (
        <p className="missing" role="note"><span className="bd pending">매입가 미입력</span> 주문할 때 상품에 매입가가 없어 매입가 없이 기록되었습니다. 정산에서 따로 표시되고 매출이익에 들어가지 않습니다.</p>
      ) : (
        <p style={{ margin: "0 0 8px" }}>
          {SOURCE_KO[p.source ?? ""] ?? p.source}{p.supplierName ? ` · ${p.supplierName}` : ""} · 매입가 {won(p.unitCost)} (주문 때 고정) · 합계 {won(p.costTotal)}
        </p>
      )}
      {p.margin && (
        <p style={{ margin: "0 0 8px" }}>
          매출이익{p.margin.estimate ? " (이행 전 예상)" : ""}: <b style={p.margin.amount < 0 ? { color: "var(--errInk)" } : undefined}>{won(p.margin.amount)}</b>
          {p.margin.bp !== null && <span className="fine"> ({(p.margin.bp / 100).toFixed(1)}%)</span>}
          <span className="fine"> = 플랫폼 몫 {won(p.platformShare)} − 매입가 {won(p.margin.estimate ? p.costTotal : p.costRecognised)}</span>
        </p>
      )}
      {p.costRows.length > 0 && (
        <div className="tblwrap">
          <table className="tbl">
            <thead><tr><th scope="col">구분</th><th scope="col">정산 월</th><th scope="col">수량</th><th scope="col">매입가</th><th scope="col">금액</th><th scope="col">공급자 정산서</th></tr></thead>
            <tbody>
              {p.costRows.map((c) => (
                <tr key={c.id}>
                  <td className="nw">{c.kind === "ORIGINAL" ? "수령 (매입 대금)" : "반품 차감"}</td>
                  <td className="nw">{c.month}</td>
                  <td className="nw">{c.qty}</td>
                  <td className="money nw">{won(c.unitCost)}</td>
                  <td className="money nw">{won(c.amount)}</td>
                  <td className="fine nw">{!c.shopSupplierId ? "자체 재고 (지급 없음)" : c.statementId ? "정산서 포함" : "미정산"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
