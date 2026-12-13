"use client";

import { useEffect, useState } from "react";
import type { supplierOwnSettlement } from "@/server/commerce/own";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { fmtDateTime } from "./labels";
import { PeriodPicker, periodFor, type Period } from "./StoreStats";
import {
  CATEGORY_KO, INVOICE_STATUS_BD, INVOICE_STATUS_KO, ORDER_STATUS_BD, ORDER_STATUS_KO, PAYOUT_STATUS_KO, RULE_CODE_KO, STATEMENT_STATUS_BD, STATEMENT_STATUS_KO, won,
} from "./OrderLabels";
import { useMe } from "./StaffShell";

type Res = Awaited<ReturnType<typeof supplierOwnSettlement>>;
type SupplierRes = Extract<Res, { orders: unknown }>;
type AdRes = Extract<Res, { invoices: unknown }>;

/**
 * 내 정산 (판매자 · 여행사 · 광고주) — GET /api/seller/settlement. The account comes from the session. Orders of own
 * products with deductions and net, monthly statements; ADVERTISER: own ad fee invoices. No customer data.
 */
export function CommerceOwn() {
  const me = useMe();
  const [p, setP] = useState<Period>(() => periodFor("this"));
  const [res, setRes] = useState<Res | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    api<Res>(`/api/seller/settlement?from=${p.from}&to=${p.to}`).then(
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
  }, [p]);
  return (
    <>
      <h1 style={{ fontSize: 20, margin: "0 0 6px" }}>{me.role === "ADVERTISER" ? "광고비 청구·입금" : `내 정산 ${me.role === "AGENCY" ? "(여행 상품)" : "(쇼핑 상품)"}`}</h1>
      <PeriodPicker value={p} onChange={setP} />
      <p className="fine" style={{ margin: "0 0 8px" }}>{p.from} ~ {p.to}</p>
      <ErrorBox error={err} />
      {res && "travelCommission" in res && res.travelCommission && (
        <section className="asec" aria-labelledby="own-travel">
          <h2 id="own-travel">여행사 직접 수납 예약 · 플랫폼 수수료</h2>
          <p className="fine" style={{ marginTop: 0 }}>
            2026-12-09부터 여행 상품은 여행사가 고객 대금을 직접 받고, 플랫폼 수수료를 이용일 다음 날(취소된 예약은 취소일 다음 날)까지 납부합니다. 나눠서 내도 되며, 운영자가 입금을 확인할 때마다 입금액과 남은 금액이 바뀝니다.
            {hasLegacy(res) ? " 아래 주문 목록은 그 전에 플랫폼이 고객 대금을 받은 주문입니다." : ""}
          </p>
          <div className="cards" style={{ marginBottom: 8 }}>
            <div className="card"><span className="fine">예약 {res.travelCommission.count}건 · 확정 수수료 합계</span><b className="cm-num">{won(res.travelCommission.commissionDue)}</b></div>
            <div className="card"><span className="fine">입금 확인</span><b className="cm-num">{won(res.travelCommission.paid)}</b></div>
            <div className="card"><span className="fine">남은 금액 · {res.travelCommission.unpaidCount}건{res.travelCommission.partialCount ? ` (일부 입금 ${res.travelCommission.partialCount}건)` : ""}</span><b className="cm-num">{won(res.travelCommission.unpaid)}</b></div>
            <div className="card"><span className="fine">기한 지남 · {res.travelCommission.overdueCount}건</span><b className="cm-num">{won(res.travelCommission.overdue)}</b></div>
            <div className="card"><span className="fine">예상 수수료 (결과 입력 전) · {res.travelCommission.provisionalCount}건</span><b className="cm-num">{won(res.travelCommission.provisional)}</b>{res.travelCommission.resultNeededCount ? <span className="fine">결과 입력 필요 {res.travelCommission.resultNeededCount}건</span> : null}</div>
          </div>
          <a className="mini pri" href={res.travelCommission.link}>예약 실적·수수료 보기 →</a>
        </section>
      )}
      {!res ? !err && <p className="fine" role="status">불러오는 중…</p> : res.kind === "AD" ? <AdView r={res as AdRes} /> : res.kind === "AGENCY" && !hasLegacy(res) ? null : <SupplierView r={res as SupplierRes} />}
      {res && <p className="note">{res.note}</p>}
    </>
  );
}

/** AGENCY: platform-collected travel orders from before 2026-12-09 (shown only when there is any in the period) */
const hasLegacy = (r: Res) => r.kind !== "AD" && ((r as SupplierRes).orders.length > 0 || (r as SupplierRes).statements.length > 0);

function AdView({ r }: { r: AdRes }) {
  return (
    <>
      <div className="cards" style={{ marginBottom: 12 }}>
        <div className="card"><span className="fine">광고비 (공급가액)</span><b className="cm-num">{won(r.totals.amount)}</b><span className="fine">부가세 {won(r.totals.vat)} 별도</span></div>
        <div className="card"><span className="fine">입금 완료 (부가세 포함)</span><b className="cm-num">{won(r.totals.paid)}</b></div>
      </div>
      {r.invoices.length === 0 ? (
        <div className="empty">기간 안에 청구된 광고비가 없습니다.</div>
      ) : (
        <div className="tblwrap">
          <table className="tbl">
            <thead><tr><th scope="col">월</th><th scope="col">공급가액</th><th scope="col">부가세</th><th scope="col">합계</th><th scope="col">상태</th></tr></thead>
            <tbody>
              {r.invoices.map((i) => (
                <tr key={i.id}>
                  <td>{i.month}</td>
                  <td className="money">{won(i.amount)}</td>
                  <td className="money">{won(i.vatAmount)}</td>
                  <td className="money"><b>{won(i.total)}</b></td>
                  <td><span className={`bd ${INVOICE_STATUS_BD[i.status] ?? ""}`}>{INVOICE_STATUS_KO[i.status] ?? i.status}</span>{i.paidAt ? <div className="fine">{fmtDateTime(i.paidAt)}</div> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function SupplierView({ r }: { r: SupplierRes }) {
  return (
    <>
      {r.kind === "SELLER" && (
        <p className="note" style={{ margin: "0 0 12px" }}>
          {r.payoutAccount ? (
            <>정산 받을 계좌: {r.payoutAccount.bankName} <span translate="no">{r.payoutAccount.bankAccountMasked}</span> {r.payoutAccount.accountHolder} · 계좌가 바뀌면 운영자에게 알려 주세요.</>
          ) : (
            <>정산 받을 계좌가 아직 등록되지 않았습니다. 운영자에게 은행·계좌번호·예금주를 알려 주세요.</>
          )}
        </p>
      )}
      <div className="cards" style={{ marginBottom: 12 }}>
        <div className="card"><span className="fine">주문 (결제일 기준)</span><b className="cm-num">{r.totals.orders}</b></div>
        <div className="card"><span className="fine">판매 금액</span><b className="cm-num">{won(r.totals.sales)}</b><span className="fine">환불 {won(r.totals.refunds)}</span></div>
        <div className="card"><span className="fine">내 몫 (수수료 차감 후)</span><b className="cm-num">{won(r.totals.supplierNet)}</b></div>
        <div className="card"><span className="fine">지급 완료</span><b className="cm-num">{won(r.totals.paid)}</b></div>
      </div>

      <section className="asec" aria-labelledby="own-st">
        <h2 id="own-st">월 정산서</h2>
        {r.statements.length === 0 ? (
          <p className="fine">기간 안에 확정된 정산서가 없습니다. 운영자가 월 결산을 하면 표시됩니다.</p>
        ) : (
          <div className="tblwrap">
            <table className="tbl">
              <thead><tr><th scope="col">정산 월</th><th scope="col">매출</th><th scope="col">환불</th><th scope="col">차감</th><th scope="col">정산액</th><th scope="col">이월</th><th scope="col">지급액</th><th scope="col">상태</th></tr></thead>
              <tbody>
                {r.statements.map((s) => (
                  <tr key={`${s.month}-${s.seq}`}>
                    <td className="nw">{s.month}{s.seq > 1 ? ` (${s.seq})` : ""}<div className="fine">{s.orderCount}건</div></td>
                    <td className="money nw">{won(s.gross)}</td>
                    <td className="money nw">{won(s.refunds)}</td>
                    <td className="money">{won(s.deductionTotal)}{s.deductions.map((d) => <div key={d.partyName} className="fine">{d.partyName} {won(d.amount)}{d.vatAmount ? ` + 부가세 ${won(d.vatAmount)}` : ""}</div>)}</td>
                    <td className="money nw">{won(s.net)}</td>
                    <td className="money nw">{won(s.carryIn)}</td>
                    <td className="money nw"><b>{won(s.payable)}</b></td>
                    <td className="nw">
                      <span className={`bd ${STATEMENT_STATUS_BD[s.status] ?? ""}`}>{STATEMENT_STATUS_KO[s.status] ?? s.status}</span>
                      {s.payout && <div className="fine">{PAYOUT_STATUS_KO[s.payout.status] ?? s.payout.status} · 기한 {s.payout.dueDate}{s.payout.paidAt ? ` · ${fmtDateTime(s.payout.paidAt)}` : ""}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="asec" aria-labelledby="own-or">
        <h2 id="own-or">주문별 내역</h2>
        {r.orders.length === 0 ? (
          <p className="fine">기간 안에 결제된 주문이 없습니다.</p>
        ) : (
          <div className="tblwrap">
            <table className="tbl">
              <thead><tr><th scope="col">주문</th><th scope="col">상품</th><th scope="col">금액</th><th scope="col">상태</th><th scope="col">차감 (수수료)</th><th scope="col">내 몫</th><th scope="col">정산 월</th></tr></thead>
              <tbody>
                {r.orders.map((o) => (
                  <tr key={o.orderNo}>
                    <td className="nw">{o.orderNo}<div className="fine">결제 {fmtDateTime(o.paidAt)}</div></td>
                    <td>{o.itemTitle}<div className="fine">{CATEGORY_KO[o.category] ?? o.category} · {o.qty}개{o.serviceDate ? ` · 이용일 ${o.serviceDate}` : ""}</div></td>
                    <td className="money nw">{won(o.amount)}{o.refundAmount > 0 && <div className="fine">환불 {won(o.refundAmount)} ({o.refunds.map((x) => RULE_CODE_KO[x.ruleCode] ?? x.ruleCode).join(", ")})</div>}</td>
                    <td className="nw"><span className={`bd ${ORDER_STATUS_BD[o.status] ?? ""}`}>{ORDER_STATUS_KO[o.status] ?? o.status}</span></td>
                    <td className="fine">{o.deductions.map((d) => <div key={d.partyName}>{d.partyName} {won(d.amount)}{d.vatAmount ? ` + 부가세 ${won(d.vatAmount)}` : ""}</div>)}</td>
                    <td className="money nw"><b>{won(o.supplierNet)}</b></td>
                    <td className="nw">{o.settleMonth ?? <span className="fine">{o.status === "PAID" ? (o.kind === "TRAVEL" ? "이용 후 정해짐" : "고객 수령 후 정해짐") : "—"}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
