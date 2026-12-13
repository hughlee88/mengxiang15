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
  id: string; listingNo: string | null; dealKind: string; payerSide: string; contractDate: string | null; paymentCompletedAt: string | null; adFeeReceivedOn?: string | null; settleMonth: string | null;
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
export function SettlementOwn({ url, title, intro, period }: { url: string; title?: string; intro?: string; period?: Period }) {
  const [own, setP] = useState<Period>(() => periodFor("this"));
  /** `period` given: the page has one shared period picker (내 매장) */
  const p = period ?? own;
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

  return (
    <section className="asec" aria-labelledby="own-h">
      <h2 id="own-h">{title ?? "내 정산"}</h2>
      {intro && <p className="fine" style={{ marginTop: 0 }}>{intro}</p>}
      {!period && <PeriodPicker value={p} onChange={setP} />}
      <ErrorBox error={err} />
      {d && <OwnTable d={d} />}
    </section>
  );
}

/** own shares table (also the 이전 방식 section of the broker's 광고료 screen) */
function OwnTable({ d }: { d: Own }) {
  const feeDetail = !!d.items.some((i) => i.feeAmount !== undefined);
  return (
        <>
          <div className="cards" style={{ marginBottom: 10 }}>
            <div className="card"><span className="fine">예상 (입금·집행 전)</span><b className="rs-amt">{won(d.totals.estimated)}</b></div>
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
                    <th scope="col">물건</th><th scope="col">거래 · 기준</th><th scope="col">계약일 · 정산 기준일</th>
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
                      <td className="nw">
                        {i.contractDate ?? "—"}
                        <div className="fine">
                          {i.payerSide === "AD_FEE"
                            ? i.adFeeReceivedOn ? `광고료 전액 입금 ${i.adFeeReceivedOn}` : "광고료 전액 입금 전"
                            : i.paymentCompletedAt ? `집행 ${fmtKst(i.paymentCompletedAt)}` : "대금 집행 전"}
                        </div>
                      </td>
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
  );
}

type AdStatus = "REVIEW" | "REJECTED" | "AWAITING" | "PARTIAL" | "PAID";
interface BrokerAdItem {
  inquiryId: string; listingNo: string; contractDate: string; adFee: number; vat: number; total: number; paid: number; remaining: number;
  status: AdStatus; paidInFullOn: string | null; estimated: boolean;
}
interface BrokerAd {
  period: Period; items: BrokerAdItem[];
  totals: { count: number; adFee: number; vat: number; total: number; review: number; remaining: number; paid: number; partialCount: number };
  note: string; legacy: Own | null;
}
const AD_KO: Record<AdStatus, string> = { REVIEW: "확인 대기", REJECTED: "반려 · 수정 필요", AWAITING: "입금 대기", PARTIAL: "일부 입금", PAID: "입금 완료" };
const AD_BD: Record<AdStatus, string> = { REVIEW: "draft", REJECTED: "miss", AWAITING: "pending", PARTIAL: "miss", PAID: "approved" };

/** BROKER 내 정산 (2026-12-12): the office's 광고료 per contract — no QR store / interpreter shares, no other offices. */
function BrokerAdFees() {
  const [p, setP] = useState<Period>(() => periodFor("this"));
  const [d, setD] = useState<BrokerAd | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    api<BrokerAd>(`/api/broker/settlement?from=${p.from}&to=${p.to}`).then(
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
  }, [p]);
  return (
    <>
      <section className="asec" aria-labelledby="ad-h">
        <h2 id="ad-h">우리 사무소 광고료</h2>
        <p className="fine" style={{ marginTop: 0 }}>
          계약마다 플랫폼에 내는 광고료입니다. 광고료는 중개사가 최종 결정합니다(앱의 중개보수 계산은 참고값). 운영자가 계약을 확인하면 합계(광고료 + 부가세)를 플랫폼 계좌로 보내 주세요(계좌 정보는 운영자에게 위챗·전화로 확인, 송금할 때 통장 표시에 물건 번호 R-… 적기). 나눠서 보내도 됩니다. 세금계산서는 플랫폼이 사무소별로 한 달에 한 번 발행합니다.
        </p>
        <PeriodPicker value={p} onChange={setP} />
        <ErrorBox error={err} />
        {d && (
          <>
            <div className="cards" style={{ marginBottom: 10 }}>
              <div className="card"><span className="fine">확인 대기</span><b className="rs-amt">{won(d.totals.review)}</b></div>
              <div className="card"><span className="fine">남은 금액 (보낼 금액){d.totals.partialCount > 0 ? ` · 일부 입금 ${d.totals.partialCount}건` : ""}</span><b className="rs-amt">{won(d.totals.remaining)}</b></div>
              <div className="card"><span className="fine">입금된 금액</span><b className="rs-amt">{won(d.totals.paid)}</b></div>
            </div>
            {d.items.length === 0 ? (
              <p className="empty">이 기간에 광고료 건이 없습니다.</p>
            ) : (
              <div className="tblwrap">
                <table className="tbl">
                  <caption className="sr-only">우리 사무소 광고료 {d.period.from} ~ {d.period.to}</caption>
                  <thead>
                    <tr>
                      <th scope="col">물건 번호</th><th scope="col">계약일</th><th scope="col">광고료</th><th scope="col">부가세</th><th scope="col">합계</th>
                      <th scope="col">입금액</th><th scope="col">남은 금액</th><th scope="col">상태</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.items.map((i) => (
                      <tr key={i.inquiryId}>
                        <td className="nw"><b translate="no">{i.listingNo}</b><div><Link className="fine" href={`/admin/inquiries/${i.inquiryId}/contract`}>계약 보기</Link></div></td>
                        <td className="nw">{i.contractDate}</td>
                        <td className="money nw">{won(i.adFee)}</td>
                        <td className="money nw">{won(i.vat)}{i.estimated && <div className="fine">확인 전 예상</div>}</td>
                        <td className="money nw"><b>{won(i.total)}</b></td>
                        <td className="money nw">{i.estimated ? "—" : won(i.paid)}</td>
                        <td className="money nw">{i.estimated ? "—" : i.remaining > 0 ? <b>{won(i.remaining)}</b> : won(0)}</td>
                        <td className="nw"><span className={`bd ${AD_BD[i.status]}`}>{AD_KO[i.status]}</span>{i.paidInFullOn && <div className="fine">{i.paidInFullOn}</div>}</td>
                      </tr>
                    ))}
                    <tr className="rs-total">
                      <td colSpan={2}><b>합계 {d.totals.count}건</b></td>
                      <td className="money nw">{won(d.totals.adFee)}</td>
                      <td className="money nw">{won(d.totals.vat)}</td>
                      <td className="money nw"><b>{won(d.totals.total)}</b></td>
                      <td className="money nw">{won(d.totals.paid)}</td>
                      <td className="money nw"><b>{won(d.totals.remaining)}</b></td>
                      <td />
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
            <p className="fine">{d.note}</p>
          </>
        )}
      </section>
      {d?.legacy && (
        <section className="asec" aria-labelledby="lg-h">
          <h2 id="lg-h">이전 방식 정산 (중개보수 배분)</h2>
          <p className="fine" style={{ marginTop: 0 }}>2026년 12월 12일 전에 확인된 계약의 우리 사무소 몫입니다.</p>
          <OwnTable d={d.legacy} />
        </section>
      )}
    </>
  );
}

/** /admin/settlement/mine — BROKER (office's shares, fee detail) / INTERPRETER (own shares) */
export function SettlementMine() {
  const me = useMe();
  if (me.role === "BROKER")
    return (
      <>
        <h1 style={{ fontSize: 20, margin: "0 0 10px" }}>내 정산</h1>
        <BrokerAdFees />
      </>
    );
  if (me.role === "INTERPRETER")
    return (
      <>
        <h1 style={{ fontSize: 20, margin: "0 0 10px" }}>내 정산</h1>
        <SettlementOwn url="/api/interpreter/settlement" title="내 통역 정산" intro="배정받은 상담이 계약으로 이어진 건의 통역원 몫(중개사 광고료의 일부)입니다. 광고료가 모두 입금된 것을 운영자가 확인하면 지급 대상이 됩니다." />
      </>
    );
  return <p className="empty">이 계정에는 개인 정산 화면이 없습니다.</p>;
}
