"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import type { commerceMonthOverview, commerceSummary } from "@/server/commerce/settlement";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { fmtDateTime } from "./labels";
import { OrderDialog } from "./OrderDialog";
import { PayeeBankCell, type PayeeBankView } from "./PayoutMonth";
import {
  CATEGORY_KO, PAYOUT_STATUS_KO, SELLER_TYPE_KO, STATEMENT_STATUS_BD, STATEMENT_STATUS_KO, addMonths, kstLocalInput, kstLocalToIso, kstMonth, won,
} from "./OrderLabels";

type Overview = Awaited<ReturnType<typeof commerceMonthOverview>>;
type Payout = Overview["payouts"][number];
type SupplierStatement = Overview["supplierStatements"][number];
type Summary = Awaited<ReturnType<typeof commerceSummary>>;
interface Statement {
  id?: string;
  sellerType: string;
  sellerId: string | null;
  sellerName: string | null;
  gross: number;
  refunds: number;
  deductions: Record<string, { code: string; nameKo: string; amount: number; vatAmount: number }> | unknown;
  deductionTotal: number;
  net: number;
  carryIn: number;
  payable: number;
  orderCount: number;
  status: string;
  lateRows?: number;
  payout?: Payout | null;
  bank?: PayeeBankView;
}

/** payee account of a seller / agency statement (same mapping as the server's supplierPayee) */
const sellerTarget = (s: Statement) => ({ accountKind: s.sellerType === "AGENCY" ? "AGENCY" : "USER", accountId: s.sellerId ?? "" });

const dedLines = (d: Statement["deductions"]) =>
  Object.values((d ?? {}) as Record<string, { nameKo: string; amount: number; vatAmount: number }>).map((x) => `${x.nameKo} ${won(x.amount)}${x.vatAmount ? ` + 부가세 ${won(x.vatAmount)}` : ""}`);

/** 쇼핑·여행 정산 (판매자·여행사 월 결산): 미리보기 → 결산(close) · 다시 결산(reopen) · 지급 처리 · 결제 완료·이행 대기 · 월별/업체별 합계. */
export function CommerceSettlement() {
  const [month, setMonth] = useState(() => addMonths(kstMonth(), -1));
  const [ov, setOv] = useState<Overview | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | "close" | "reopen">(null);
  const [pay, setPay] = useState<Payout | null>(null);
  const [paySup, setPaySup] = useState<SupplierStatement | null>(null);

  const load = useCallback(async () => {
    try {
      setOv(await api<Overview>(`/api/admin/commerce/settlement?month=${month}`));
      setErr(null);
    } catch (e) {
      setErr(e);
      setOv(null);
    }
  }, [month]);
  useEffect(() => {
    const h = setTimeout(load, 0);
    return () => clearTimeout(h);
  }, [load]);

  const statements = (ov?.statements ?? []) as Statement[];
  const aw = ov?.awaitingFulfilment;
  const isCurrentOrFuture = month >= kstMonth();

  return (
    <>
      <h1 style={{ fontSize: 20, margin: "0 0 6px" }}>쇼핑·여행 정산</h1>
      <p className="fine" style={{ marginTop: 0 }}>
        정산 월 = 이행(쇼핑: 고객 수령 / 여행: 이용 완료) 시각의 한국 시간 월. 결산하면 판매자·여행사별 정산서, 상품 공급자 정산서와 지급 대상이 만들어지고, 익월 지급 기한(설정한 날짜)까지 지급합니다.
      </p>
      <div className="filters">
        <label>
          정산 월
          <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </label>
        <button className="mini" type="button" onClick={() => setMonth(addMonths(month, -1))}>← 이전 달</button>
        <button className="mini" type="button" onClick={() => setMonth(addMonths(month, 1))}>다음 달 →</button>
        {ov && !ov.closing && (
          <button className="mini pri" type="button" disabled={isCurrentOrFuture} onClick={() => setConfirm("close")} title={isCurrentOrFuture ? "끝나지 않은 달은 결산할 수 없습니다" : undefined}>
            {month} 결산하기
          </button>
        )}
        {ov?.closing && <button className="mini" type="button" onClick={() => setConfirm("reopen")}>다시 결산 (reopen)</button>}
      </div>
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      <ErrorBox error={err} />
      {!ov ? (
        !err && <p className="fine" role="status">불러오는 중…</p>
      ) : (
        <>
          <p className="note">
            {ov.closing
              ? `결산 완료 · ${fmtDateTime(ov.closing.closedAt)}${ov.closing.reopenCount ? ` · 다시 결산 ${ov.closing.reopenCount}회` : ""}`
              : isCurrentOrFuture
                ? "아직 끝나지 않은 달입니다. 아래는 지금까지의 미리보기입니다."
                : "결산 전입니다. 아래 정산서는 미리보기(PREVIEW)이며 결산하면 확정됩니다."}
          </p>
          <PayTotalsBox t={ov.payTotals} dueDay={ov.payoutDueDay} />

          <RevenueBox r={ov.revenue} ads={ov.ads} month={month} />

          <section className="asec" aria-labelledby="cm-st">
            <h2 id="cm-st">판매자·여행사 정산서 {ov.closing ? "" : "(미리보기)"}</h2>
            {statements.length === 0 ? (
              <p className="fine">이 달에 정산할 판매자·여행사 주문이 없습니다. (플랫폼 직접 판매는 정산서가 없습니다)</p>
            ) : (
              <div className="tblwrap">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th scope="col">공급자</th><th scope="col">상태</th><th scope="col">매출</th><th scope="col">환불</th><th scope="col">차감 (수수료+부가세)</th>
                      <th scope="col">정산액</th><th scope="col">이월</th><th scope="col">지급액</th><th scope="col">주문</th><th scope="col">지급</th>
                    </tr>
                  </thead>
                  <tbody>
                    {statements.map((s) => (
                      <tr key={s.id ?? `${s.sellerType}|${s.sellerId}`}>
                        <td>
                          {s.sellerName ?? s.sellerId}<div className="fine">{SELLER_TYPE_KO[s.sellerType] ?? s.sellerType}</div>
                          {s.sellerId && <div className="fine"><PayeeBankCell bank={s.bank} target={sellerTarget(s)} label={s.sellerName ?? ""} /></div>}
                        </td>
                        <td className="nw"><span className={`bd ${STATEMENT_STATUS_BD[s.status] ?? ""}`}>{STATEMENT_STATUS_KO[s.status] ?? s.status}</span></td>
                        <td className="money nw">{won(s.gross)}</td>
                        <td className="money nw">{won(s.refunds)}</td>
                        <td className="money">{won(s.deductionTotal)}{dedLines(s.deductions).map((l) => <div key={l} className="fine">{l}</div>)}</td>
                        <td className="money nw">{won(s.net)}</td>
                        <td className="money nw">{won(s.carryIn)}</td>
                        <td className="money nw"><b>{won(s.payable)}</b></td>
                        <td className="nw">{s.orderCount}건{s.lateRows ? <div className="fine">이전 달 이월분 포함</div> : null}</td>
                        <td className="nw">
                          {s.payout ? (
                            s.payout.status === "PENDING" ? (
                              <button className="mini pri sm" onClick={() => setPay(s.payout!)}>지급 처리</button>
                            ) : (
                              <span className="bd approved">지급 {s.payout.paidAt ? fmtDateTime(s.payout.paidAt) : ""}</span>
                            )
                          ) : s.status === "CARRIED" ? <span className="fine">다음 달로 이월</span> : "—"}
                          {s.payout && <div className="fine">기한 {s.payout.dueDate}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="asec" aria-labelledby="cm-sup">
            <h2 id="cm-sup">상품 공급자 정산서 (매입 대금) {ov.closing ? "" : "(미리보기)"}</h2>
            <p className="fine" style={{ marginTop: 0 }}>
              플랫폼 매입 상품을 고객이 받은 달에 매입가 × 수량을 공급자에게 줍니다. 수령 후 반품으로 상품이 돌아오면 반품 달에 차감합니다. 지급 기한은 판매자와 같은 익월 {ov.payoutDueDay}일까지입니다. 플랫폼 자체 재고는 정산서가 없습니다.
            </p>
            {ov.supplierStatements.length === 0 ? (
              <p className="fine">이 달에 정산할 상품 공급자 매입 대금이 없습니다.</p>
            ) : (
              <div className="tblwrap">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th scope="col">공급자</th><th scope="col">상태</th><th scope="col">매입 대금</th><th scope="col">반품 차감</th><th scope="col">이월</th>
                      <th scope="col">지급액</th><th scope="col">주문·반품</th><th scope="col">지급</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ov.supplierStatements.map((x) => (
                      <tr key={x.id ?? x.shopSupplierId}>
                        <td>
                          {x.supplierName ?? x.shopSupplierId}<div className="fine">상품 공급자</div>
                          <div className="fine"><PayeeBankCell memo={x.bankMemoMasked} target={{ shopSupplierId: x.shopSupplierId }} label={x.supplierName ?? ""} /></div>
                        </td>
                        <td className="nw"><span className={`bd ${STATEMENT_STATUS_BD[x.status] ?? ""}`}>{STATEMENT_STATUS_KO[x.status] ?? x.status}</span></td>
                        <td className="money nw">{won(x.gross)}</td>
                        <td className="money nw">{x.returns ? `−${won(x.returns)}` : won(0)}</td>
                        <td className="money nw">{won(x.carryIn)}</td>
                        <td className="money nw"><b>{won(x.payable)}</b></td>
                        <td className="nw">{x.orderCount}건{x.returnCount ? <div className="fine">반품 {x.returnCount}건</div> : null}{"lateRows" in x && x.lateRows ? <div className="fine">이전 달 이월분 포함</div> : null}</td>
                        <td className="nw">
                          {x.status === "CONFIRMED" && x.id ? (
                            <button className="mini pri sm" onClick={() => setPaySup(x)}>지급 처리</button>
                          ) : x.status === "PAID" ? (
                            <span className="bd approved">지급 {x.paidAt ? fmtDateTime(x.paidAt) : ""}</span>
                          ) : x.status === "CARRIED" ? <span className="fine">다음 달로 이월</span> : "—"}
                          {x.dueDate && <div className="fine">기한 {x.dueDate}{x.bankRef ? ` · ${x.bankRef}` : ""}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="fine">지급 합계 {won(ov.supplierTotals.payable)} · 지급 완료 {won(ov.supplierTotals.paid)}</p>
          </section>

          {aw && (
            <section className="asec" aria-labelledby="cm-aw">
              <h2 id="cm-aw">{aw.label}</h2>
              <p className="fine" style={{ marginTop: 0 }}>{aw.note}</p>
              <p><b>{aw.orderCount}건 · {won(aw.paidTotal)}</b> <span className="fine">(기준 {fmtDateTime(aw.asOf)})</span></p>
              {aw.orders.length > 0 && (
                <div className="tblwrap">
                  <table className="tbl">
                    <thead><tr><th scope="col">주문</th><th scope="col">분류</th><th scope="col">공급자</th><th scope="col">결제</th><th scope="col">금액</th><th scope="col">이용일</th></tr></thead>
                    <tbody>
                      {aw.orders.map((x) => (
                        <tr key={x.id}>
                          <td className="nw"><Link className="rowlink" href={`/admin/orders/${x.id}`}>{x.orderNo}</Link></td>
                          <td>{CATEGORY_KO[x.category] ?? x.category}</td>
                          <td>{x.sellerName}</td>
                          <td className="fine nw">{fmtDateTime(x.paidAt)}</td>
                          <td className="money nw">{won(x.paidAmount)}</td>
                          <td className="nw">{x.serviceDate ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          <section className="asec" aria-labelledby="cm-po">
            <h2 id="cm-po">지급 대상 ({month})</h2>
            {ov.payouts.length === 0 ? (
              <p className="fine">{ov.closing ? "지급할 대상이 없습니다." : "결산하면 지급 대상이 만들어집니다."}</p>
            ) : (
              <div className="tblwrap">
                <table className="tbl">
                  <thead><tr><th scope="col">당사자</th><th scope="col">받는 계정</th><th scope="col">받을 계좌</th><th scope="col">금액</th><th scope="col">지급 기한</th><th scope="col">상태</th><th scope="col">처리</th></tr></thead>
                  <tbody>
                    {ov.payouts.map((p) => (
                      <tr key={p.id}>
                        <td>{p.partyName}</td>
                        <td>{p.accountName ?? p.accountId}</td>
                        <td><PayeeBankCell bank={p.bank} target={{ accountKind: p.accountKind, accountId: p.accountId }} label={p.accountName ?? p.partyName} /></td>
                        <td className="money nw">{won(p.total)}</td>
                        <td className="nw">{p.dueDate}</td>
                        <td className="nw">{PAYOUT_STATUS_KO[p.status] ?? p.status}{p.paidAt ? <div className="fine">{fmtDateTime(p.paidAt)}{p.bankRef ? ` · ${p.bankRef}` : ""}</div> : null}</td>
                        <td>{p.status === "PENDING" ? <button className="mini pri sm" onClick={() => setPay(p)}>지급 처리</button> : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      <CommerceSummary />

      <OrderDialog open={confirm !== null} title={confirm === "reopen" ? `${month} 다시 결산` : `${month} 결산`} onClose={() => setConfirm(null)}>
        <CloseMonth
          month={month}
          reopen={confirm === "reopen"}
          amount={ov ? (ov.payTotals.preview ? ov.payTotals.preview.sellers + ov.payTotals.preview.suppliers : ov.payTotals.pending) : 0}
          onDone={(r) => {
            setConfirm(null);
            setOv(r);
            setOk(confirm === "reopen" ? `${month}을(를) 다시 결산했습니다.` : `${month} 결산을 마쳤습니다. 정산서 ${r.statements.length}건 · 지급 대상 ${r.payouts.length}건`);
          }}
        />
      </OrderDialog>
      <OrderDialog open={paySup !== null} title="공급자 매입 대금 지급 처리" onClose={() => setPaySup(null)}>
        {paySup && (
          <PayForm
            summary={<>{paySup.supplierName} · <b>{won(paySup.payable)}</b> · {paySup.month} 매입 대금 · 기한 {paySup.dueDate}<br />받을 계좌: <PayeeBankCell memo={paySup.bankMemoMasked} target={{ shopSupplierId: paySup.shopSupplierId }} label={paySup.supplierName ?? ""} /></>}
            confirmText={`${paySup.month} 매입 대금 · ${paySup.supplierName ?? ""} ${won(paySup.payable)}을 지급 완료로 기록합니다. 되돌릴 수 없습니다. 계속할까요?`}
            url={`/api/admin/commerce/supplier-statements/${paySup.id}/pay`}
            onDone={() => { setPaySup(null); setOk("공급자 지급을 기록했습니다."); load(); }}
          />
        )}
      </OrderDialog>
      <OrderDialog open={pay !== null} title="지급 처리" onClose={() => setPay(null)}>
        {pay && <PayPayout p={pay} onDone={() => { setPay(null); setOk("지급을 기록했습니다."); load(); }} />}
      </OrderDialog>
    </>
  );
}

function CloseMonth({ month, reopen, amount, onDone }: { month: string; reopen: boolean; amount: number; onDone: (r: Overview) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  return (
    <div className="f">
      <p style={{ margin: 0 }}>
        {reopen
          ? "지급 전 정산서와 지급 대상을 지우고 지금 기록으로 다시 만듭니다. 이미 지급한 건은 바뀌지 않습니다. 이후 달이 결산되어 있으면 다시 결산할 수 없습니다."
          : `${month}까지 이행된 주문(이전 달 미정산분 포함)으로 판매자·여행사별 정산서를 확정하고 지급 대상을 만듭니다. 결산 후 들어오는 환불은 다음 달에 차감됩니다.`}
      </p>
      <ErrorBox error={err} />
      <button
        className="mini pri"
        disabled={busy}
        onClick={async () => {
          const q = reopen
            ? `${month} 쇼핑·여행 결산을 다시 합니다. 지급 대기 ${won(amount)}의 정산서·지급 대상을 지우고 지금 기록으로 다시 만듭니다. 계속할까요?`
            : `${month} 쇼핑·여행 결산을 확정합니다. 미리보기 지급액 ${won(amount)} (QR매장 등 다른 당사자 몫 제외). 확정하면 정산서가 고정됩니다. 계속할까요?`;
          if (!window.confirm(q)) return;
          setBusy(true);
          setErr(null);
          try {
            onDone(await api<Overview>("/api/admin/commerce/settlement/close", { method: "POST", json: { month, ...(reopen ? { reopen: true } : {}) } }));
          } catch (e) {
            setErr(e);
            setBusy(false);
          }
        }}
      >
        {busy ? "처리 중…" : reopen ? "다시 결산" : "결산 확정"}
      </button>
    </div>
  );
}

function PayPayout({ p, onDone }: { p: Payout; onDone: () => void }) {
  return (
    <PayForm
      summary={<>{p.partyName} · {p.accountName ?? p.accountId} · <b>{won(p.total)}</b> · 기한 {p.dueDate}<br />받을 계좌: <PayeeBankCell bank={p.bank} target={{ accountKind: p.accountKind, accountId: p.accountId }} label={p.accountName ?? p.partyName} /></>}
      confirmText={`${p.month} 결산 · ${p.partyName} ${p.accountName ?? ""} ${won(p.total)}을 지급 완료로 기록합니다. 되돌릴 수 없습니다. 계속할까요?`}
      url={`/api/admin/payouts/${p.id}/pay`}
      onDone={onDone}
    />
  );
}

/** 지급 처리 form (payout or 상품 공급자 statement): {paidAt, bankRef, memo?} — final */
function PayForm({ summary, confirmText, url, onDone }: { summary: ReactNode; confirmText: string; url: string; onDone: () => void }) {
  const [paidAt, setPaidAt] = useState(() => kstLocalInput());
  const [bankRef, setBankRef] = useState("");
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!window.confirm(confirmText)) return;
    setBusy(true);
    setErr(null);
    try {
      await api(url, { method: "POST", json: { paidAt: kstLocalToIso(paidAt), bankRef: bankRef.trim(), ...(memo.trim() ? { memo: memo.trim() } : {}) } });
      onDone();
    } catch (e2) {
      setErr(e2);
      setBusy(false);
    }
  }
  return (
    <form className="f" onSubmit={submit}>
      <p style={{ margin: 0 }}>{summary}</p>
      <p className="fine" style={{ margin: 0 }}>지급 처리는 되돌릴 수 없습니다.</p>
      <label>
        지급 시각 (한국 시간) *
        <input type="datetime-local" value={paidAt} max={kstLocalInput()} onChange={(e) => setPaidAt(e.target.value)} required />
      </label>
      <label>
        이체 참조 (은행 거래번호 등) *
        <input value={bankRef} onChange={(e) => setBankRef(e.target.value)} maxLength={100} required />
      </label>
      <label>
        메모 (선택)
        <input value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={500} />
      </label>
      <ErrorBox error={err} />
      <button className="mini pri" type="submit" disabled={busy || !bankRef.trim()}>{busy ? "처리 중…" : "지급 완료로 기록"}</button>
    </form>
  );
}

/** 기간별(월) / 업체별 합계 — GET /api/admin/commerce/settlement/summary */
function CommerceSummary() {
  const [groupBy, setGroupBy] = useState<"month" | "supplier">("month");
  const [from, setFrom] = useState(() => addMonths(kstMonth(), -5));
  const [to, setTo] = useState(() => kstMonth());
  const [res, setRes] = useState<Summary | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    if (!from || !to) return;
    let live = true;
    api<Summary>(`/api/admin/commerce/settlement/summary?groupBy=${groupBy}&from=${from}&to=${to}`).then(
      (d) => {
        if (!live) return;
        setRes(d);
        setErr(null);
      },
      (e) => live && setErr(e),
    );
    return () => {
      live = false;
    };
  }, [groupBy, from, to]);
  const rows = res?.rows ?? [];
  const isMonth = res?.groupBy === "month";
  return (
    <section className="asec" aria-labelledby="cm-sum">
      <h2 id="cm-sum">합계 ({groupBy === "month" ? "월별" : "업체별"})</h2>
      <div className="filters">
        <div className="chips2" role="group" aria-label="묶는 기준" style={{ margin: 0 }}>
          <button type="button" className="pill" aria-pressed={groupBy === "month"} onClick={() => setGroupBy("month")}>월별</button>
          <button type="button" className="pill" aria-pressed={groupBy === "supplier"} onClick={() => setGroupBy("supplier")}>업체별</button>
        </div>
        <label>시작 월<input type="month" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>끝 월<input type="month" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      <p className="fine" style={{ marginTop: 0 }}>정산 월(이행 월) 기준입니다. 결제됐지만 이행 전인 주문은 포함하지 않습니다. 플랫폼 수익 = 판매자 상품 수수료 + 플랫폼 매입 상품 매출이익(매입가 차감).{groupBy === "month" ? " 광고비는 입금 완료된 청구 중 플랫폼 몫만, 청구한 광고 월에 합산합니다." : ""}</p>
      <ErrorBox error={err} />
      {rows.length === 0 ? (
        <p className="fine">{res ? "기간 안에 정산 기록이 없습니다." : "불러오는 중…"}</p>
      ) : (
        <div className="tblwrap">
          <table className="tbl">
            <thead>
              <tr>
                <th scope="col">{isMonth ? "월" : "업체"}</th><th scope="col">주문</th><th scope="col">매출</th><th scope="col">환불</th><th scope="col">순매출</th>
                <th scope="col">수수료 (당사자별)</th><th scope="col">판매자 몫</th><th scope="col">매입가</th><th scope="col">플랫폼 수익</th>{isMonth && <th scope="col">광고비 (플랫폼 몫)</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td className="nw">{isMonth ? r.key : (("sellerName" in r ? r.sellerName : null) ?? r.key)}</td>
                  <td>{r.orderCount}</td>
                  <td className="money nw">{won(r.gross)}</td>
                  <td className="money nw">{won(r.refunds)}</td>
                  <td className="money nw">{won(r.net)}</td>
                  <td className="fine">{r.fees.map((f) => <div key={f.partyTypeId}>{f.nameKo} {won(f.amount)}{f.vatAmount ? ` (+부가세 ${won(f.vatAmount)})` : ""}</div>)}</td>
                  <td className="money nw">{won(r.supplierNet)}</td>
                  <td className="money nw">{won(r.revenue.purchaseCost)}{r.revenue.costMissing.orders ? <div className="fine">매입가 미입력 {r.revenue.costMissing.orders}건</div> : null}</td>
                  <td className="money nw">
                    {won(r.revenue.sellerItemFees + r.revenue.platformItemMargin + r.revenue.travelCommission + ("realEstateAd" in r.revenue ? r.revenue.realEstateAd : 0))}
                    <div className="fine">수수료 {won(r.revenue.sellerItemFees)} · 매출이익 {won(r.revenue.platformItemMargin)}{r.revenue.travelCommission ? ` · 여행사 예약 ${won(r.revenue.travelCommission)}` : ""}{"realEstateAd" in r.revenue && r.revenue.realEstateAd ? ` · 부동산 광고 ${won(r.revenue.realEstateAd)}` : ""}</div>
                    {r.platformVat ? <div className="fine">부가세 {won(r.platformVat)}</div> : null}
                  </td>
                  {isMonth && (
                    <td className="money nw">
                      {won(("adFees" in r ? r.adFees : 0) as number)}
                      {"adGross" in r && r.adGross !== r.adFees ? <div className="fine">청구액 {won(r.adGross as number)}</div> : null}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

type Revenue = Overview["revenue"];

/** 플랫폼 수익 (owner decision 2026-12-09): 판매자 상품 수수료 + 매입 상품 매출이익 (+ 광고비 + 여행사 예약 + 부동산 광고 2026-12-12) */
function RevenueBox({ r, ads, month }: { r: Revenue; ads: Overview["ads"]; month: string }) {
  return (
    <section className="asec" aria-labelledby="cm-rev">
      <h2 id="cm-rev">플랫폼 수익 ({month}, 정산 월 기준)</h2>
      <div className="tblwrap">
        <table className="tbl">
          <tbody>
            <tr><th scope="row">판매자 상품 수수료</th><td className="money nw">{won(r.sellerItemFees)}</td><td className="fine">부가세 별도 (12월 9일 이전에 받은 여행 상품 주문 포함)</td></tr>
            <tr><th scope="row">여행사 예약 수수료</th><td className="money nw">{won(r.travelCommission)}</td><td className="fine">부가세 별도 · 이용 완료·노쇼는 이용일, 취소는 취소일이 속한 달 ({r.travelBookings}건) · 받을 돈 기준 — 실제 입금은 「여행 예약 실적」에서 확인</td></tr>
            <tr><th scope="row">부동산 광고 수익</th><td className="money nw">{won(r.realEstateAd)}</td><td className="fine">부가세 별도 · 중개사무소 광고료 중 플랫폼 몫 (QR 매장·통역원 몫 제외) · 광고료 전액 입금이 확인된 달 ({r.realEstateAdContracts}건) · 자세한 내용은 「부동산 정산」</td></tr>
            <tr>
              <th scope="row">플랫폼 매입 상품 매출이익</th>
              <td className="money nw" style={r.platformItemMargin < 0 ? { color: "var(--errInk)" } : undefined}>{won(r.platformItemMargin)}</td>
              <td className="fine">플랫폼 몫 {won(r.platformItemShare)} − 매입가 {won(r.purchaseCost)} (QR매장 등 다른 당사자 몫은 이미 빠짐)</td>
            </tr>
            <tr>
              <th scope="row">광고비 (입금 완료, 플랫폼 몫)</th>
              <td className="money nw">{won(r.adFees)}</td>
              <td className="fine">부가세 별도 · 이 달 광고비 청구 중 입금 완료된 {ads.invoices}건 (청구액 {won(ads.amount)}) 중 플랫폼 몫 · 입금한 달이 아니라 청구한 광고 월 기준</td>
            </tr>
            <tr className="rs-total"><th scope="row">합계</th><td className="money nw"><b>{won(r.total)}</b></td><td /></tr>
          </tbody>
        </table>
      </div>
      {r.costMissing.orders > 0 && (
        <p className="missing" role="note" style={{ marginTop: 8 }}>
          <span className="bd pending">매입가 미입력</span> 매입가 없이 기록된 플랫폼 상품 주문 {r.costMissing.orders}건 (플랫폼 몫 {won(r.costMissing.platformShare)})은 매출이익에 넣지 않았습니다. 상품에 매입가를 넣어도 지난 주문은 바뀌지 않습니다.
        </p>
      )}
    </section>
  );
}

/** 지급 대상 합계 (owner decision 2026-12-10): 판매자·당사자 + 상품 공급자 */
function PayTotalsBox({ t, dueDay }: { t: Overview["payTotals"]; dueDay: number }) {
  if (t.preview)
    return (
      <p className="note">
        지급 대상 합계는 결산하면 확정됩니다. 미리보기 지급액: 판매자·여행사 {won(t.preview.sellers)} · 상품 공급자 {won(t.preview.suppliers)}
        {" "}(QR매장 등 다른 당사자 몫은 결산 때 계산) · 지급 기한 익월 {dueDay}일까지
      </p>
    );
  return (
    <div className="note" role="group" aria-label="지급 대상 합계">
      <b>지급 대상 합계 {won(t.all)}</b> (대기 {won(t.pending)} · 지급 {won(t.paid)}) · 지급 기한 익월 {dueDay}일까지
      <div className="fine">
        판매자·당사자 {won(t.sellers.all)} (대기 {won(t.sellers.pending)} · 지급 {won(t.sellers.paid)})
        {" / "}상품 공급자 {won(t.suppliers.all)} (대기 {won(t.suppliers.pending)} · 지급 {won(t.suppliers.paid)})
      </div>
    </div>
  );
}
