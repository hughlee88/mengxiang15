"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { useMe } from "./StaffShell";
import { PeriodPicker, periodFor, type Period } from "./StoreStats";
import { DEAL_KO, SIDE_KO, fmtKst, payoutLabel, pctBp, won } from "./SettlementCommon";

type OwnStatus = "ESTIMATED" | "PAYABLE" | "PAID";
interface OwnItem {
  id: string; listingNo: string | null; dealKind: string; payerSide: string; contractDate: string | null; paymentCompletedAt: string | null; settleMonth: string | null;
  ratioBp: number; amount: number; status: OwnStatus;
  payout: { month: string; status: string; dueDate: string; paidAt: string | null } | null;
  inquiryId?: string; contractId?: string; transactionAmount?: number; feeAmount?: number; rateAppliedBp?: number | null;
}
interface Own { period: Period; accountKind: string; items: OwnItem[]; totals: { estimated: number; payable: number; paid: number; count: number }; note: string }

const OWN_KO: Record<OwnStatus, string> = { ESTIMATED: "예상", PAYABLE: "지급 대상", PAID: "지급 완료" };
const OWN_BD: Record<OwnStatus, string> = { ESTIMATED: "draft", PAYABLE: "pending", PAID: "approved" };

/**
 * 내 정산 (STORE / BROKER / INTERPRETER): own real-estate fee shares only, from the role's own API (account from the
 * session). Store: no inquiry links, no fee detail (the API does not send them).
 */
export function SettlementOwn({ url, title, intro }: { url: string; title?: string; intro?: string }) {
  const [p, setP] = useState<Period>(() => periodFor("this"));
  const [d, setD] = useState<Own | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    api<Own>(`${url}?from=${p.from}&to=${p.to}`).then(
      (x) => {
        if (!live) return;
        setD(x);
        setErr(null);
      },
      (e) => live && setErr(e),
    );
    return () => {
      live = false;
    };
  }, [url, p]);

  const feeDetail = !!d?.items.some((i) => i.feeAmount !== undefined);
  return (
    <section className="asec" aria-labelledby="own-h">
      <h2 id="own-h">{title ?? "내 정산"}</h2>
      {intro && <p className="fine" style={{ marginTop: 0 }}>{intro}</p>}
      <PeriodPicker value={p} onChange={setP} />
      <ErrorBox error={err} />
      {d && (
        <>
          <div className="cards" style={{ marginBottom: 10 }}>
            <div className="card"><span className="fine">예상 (대금 집행 전)</span><b className="rs-amt">{won(d.totals.estimated)}</b></div>
            <div className="card"><span className="fine">확정 · 지급 대상</span><b className="rs-amt">{won(d.totals.payable)}</b></div>
            <div className="card"><span className="fine">지급 완료</span><b className="rs-amt">{won(d.totals.paid)}</b></div>
          </div>
          {d.items.length === 0 ? (
            <p className="empty">이 기간에 정산할 몫이 없습니다.</p>
          ) : (
            <div className="tblwrap">
              <table className="tbl">
                <caption className="sr-only">내 정산 몫 {d.period.from} ~ {d.period.to}</caption>
                <thead>
                  <tr>
                    <th scope="col">물건</th><th scope="col">거래 · 부담 측</th><th scope="col">계약일 · 대금 집행</th>
                    {feeDetail && <th scope="col">중개보수</th>}
                    <th scope="col">비율</th><th scope="col">내 몫</th><th scope="col">상태</th><th scope="col">지급</th>
                  </tr>
                </thead>
                <tbody>
                  {d.items.map((i) => (
                    <tr key={i.id}>
                      <td className="nw">
                        <b translate="no">{i.listingNo ?? "—"}</b>
                        {i.inquiryId && <div><Link className="fine" href={feeDetail ? `/admin/inquiries/${i.inquiryId}/contract` : `/admin/inquiries/${i.inquiryId}`}>{feeDetail ? "계약 보기" : "상담 보기"}</Link></div>}
                      </td>
                      <td>{DEAL_KO[i.dealKind] ?? i.dealKind}<div className="fine">{SIDE_KO[i.payerSide] ?? i.payerSide}</div></td>
                      <td className="nw">{i.contractDate ?? "—"}<div className="fine">{i.paymentCompletedAt ? `집행 ${fmtKst(i.paymentCompletedAt)}` : "대금 집행 전"}</div></td>
                      {feeDetail && <td className="money nw">{won(i.feeAmount)}<div className="fine">{i.rateAppliedBp != null ? `요율 ${pctBp(i.rateAppliedBp)}` : ""}</div></td>}
                      <td className="money">{pctBp(i.ratioBp)}</td>
                      <td className="money nw"><b>{won(i.amount)}</b></td>
                      <td className="nw"><span className={`bd ${OWN_BD[i.status]}`}>{OWN_KO[i.status]}</span>{i.settleMonth && <div className="fine">정산 {i.settleMonth}</div>}</td>
                      <td className="fine">{payoutLabel(i.payout)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="fine">{d.note} 매월 말 결산 후 다음 달 지급 기한까지 지급됩니다.</p>
        </>
      )}
    </section>
  );
}

/** /admin/settlement/mine — BROKER (office's shares, fee detail) / INTERPRETER (own shares) */
export function SettlementMine() {
  const me = useMe();
  if (me.role === "BROKER")
    return (
      <>
        <h1 style={{ fontSize: 20, margin: "0 0 10px" }}>내 정산</h1>
        <SettlementOwn url="/api/broker/settlement" title="우리 사무소 정산" intro="운영자가 확인한 계약의 중개보수 중 우리 사무소 몫입니다. 대금 집행이 끝나야 지급 대상이 됩니다." />
      </>
    );
  if (me.role === "INTERPRETER")
    return (
      <>
        <h1 style={{ fontSize: 20, margin: "0 0 10px" }}>내 정산</h1>
        <SettlementOwn url="/api/interpreter/settlement" title="내 통역 정산" intro="배정받은 상담이 계약으로 이어진 건의 통역원 몫입니다. 대금 집행이 끝나야 지급 대상이 됩니다." />
      </>
    );
  return <p className="empty">이 계정에는 개인 정산 화면이 없습니다.</p>;
}
