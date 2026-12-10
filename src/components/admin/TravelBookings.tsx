"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { listBookings } from "@/server/travel/bookings";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { won } from "./OrderLabels";
import { BOOKING_STATUS_BD, BOOKING_STATUS_KO, COMMISSION_STATE_BD, COMMISSION_STATE_KO } from "./labels";
import { useMe } from "./StaffShell";

type Res = Awaited<ReturnType<typeof listBookings>>;

const thisMonth = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 7);

/**
 * 여행사 실적·수수료 (ADMIN: every agency, filters, totals; overdue rows red) / 예약 실적·수수료 (AGENCY: own bookings,
 * commission due / paid, due dates, transfer guidance). Owner decision 2026-12-09: the agency collects the customer's
 * money; the commission is due the day after the service date (cancellation: the day after the cancellation).
 */
export function TravelBookings() {
  const me = useMe();
  const sup = me.permissions.includes("travel_booking:supervise");
  const [agencyId, setAgencyId] = useState("");
  const [month, setMonth] = useState("");
  const [status, setStatus] = useState("");
  const [commission, setCommission] = useState("");
  const [res, setRes] = useState<Res | null>(null);
  const [err, setErr] = useState<unknown>(null);

  const load = useCallback(async () => {
    const qs = new URLSearchParams();
    if (sup && agencyId) qs.set("agencyId", agencyId);
    if (month) qs.set("month", month);
    if (status) qs.set("status", status);
    if (commission) qs.set("commission", commission);
    try {
      setRes(await api<Res>(`/api/travel-bookings?${qs}`));
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, [sup, agencyId, month, status, commission]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch for the current filters
    load();
  }, [load]);

  const t = res?.totals;
  return (
    <>
      <h1 style={{ fontSize: 20, margin: "0 0 6px" }}>{sup ? "여행사 실적·수수료" : "예약 실적·수수료"}</h1>
      <p className="fine" style={{ marginTop: 0 }}>
        {sup
          ? "여행사가 고객 대금을 직접 받고 예약 실적을 입력합니다. 플랫폼 수수료는 결과(이용 완료·노쇼·취소)가 입력되면 확정되고, 이용일 다음 날(취소는 취소일 다음 날)까지 여행사가 납부합니다. 기한이 지나면 빨간 줄로 표시하고 여행사와 운영자에게 매일 알립니다. 이용일이 지났는데 아직 예약 확정이면 '결과 입력 필요'로 표시하고 매일 알립니다(이 수수료는 예상 금액이라 미납·연체에 넣지 않습니다)."
          : "고객 대금은 여행사가 직접 받습니다. 예약 문의 화면에서 예약 확정을 입력하고, 이용 후 '이용 완료'(또는 취소·노쇼)로 바꿔 주세요. 결과를 입력해야 수수료가 확정되며, 이용일 다음 날까지 납부합니다. 이용일이 지났는데 결과가 없으면 '결과 입력 필요'로 표시하고 매일 알립니다."}
      </p>
      {!sup && res && <p className="warn" style={{ margin: "0 0 10px" }}><b>수수료 송금 안내</b> · {res.bankGuidance}</p>}

      <form className="filters" onSubmit={(e) => e.preventDefault()} aria-label="검색 조건">
        {sup && (
          <label>
            여행사
            <select value={agencyId} onChange={(e) => setAgencyId(e.target.value)}>
              <option value="">전체</option>
              {(res?.agencies ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}{a.active ? "" : " (비활성)"}</option>)}
            </select>
          </label>
        )}
        <label>
          이용월
          <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        </label>
        {month && <button type="button" className="mini" onClick={() => setMonth("")}>전체 기간</button>}
        {!month && <button type="button" className="mini" onClick={() => setMonth(thisMonth())}>이번 달</button>}
        <label>
          예약 상태
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">전체</option>
            {Object.entries(BOOKING_STATUS_KO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label>
          수수료
          <select value={commission} onChange={(e) => setCommission(e.target.value)}>
            <option value="">전체</option>
            <option value="overdue">기한 지남 · 미납</option>
            <option value="unpaid">미납 전체</option>
            <option value="provisional">예상 (결과 입력 전)</option>
            <option value="paid">납부 확인</option>
            <option value="none">납부할 수수료 없음</option>
          </select>
        </label>
      </form>

      <ErrorBox error={err} />
      {t && (
        <div className="cards" style={{ margin: "10px 0 12px" }}>
          <div className="card"><span className="fine">예약 {t.count}건 · 받은 금액</span><b className="cm-num">{won(t.amount)}</b><span className="fine">환불 {won(t.refund)} · 여행사 보유 {won(t.kept)}</span></div>
          <div className="card"><span className="fine">확정 수수료 합계 (부가세 포함)</span><b className="cm-num">{won(t.commissionDue)}</b><span className="fine">납부 확인 {won(t.paid)}</span></div>
          <div className="card"><span className="fine">미납</span><b className="cm-num">{won(t.unpaid)}</b></div>
          <div className="card"><span className="fine">기한 지남 · {t.overdueCount}건</span><b className="cm-num" style={t.overdue ? { color: "var(--errInk)" } : undefined}>{won(t.overdue)}</b></div>
          <div className="card"><span className="fine">예상 수수료 (결과 입력 전) · {t.provisionalCount}건</span><b className="cm-num">{won(t.provisional)}</b>{t.resultNeededCount ? <span className="fine" style={{ color: "var(--errInk)" }}>결과 입력 필요 {t.resultNeededCount}건</span> : <span className="fine">미납·연체에 넣지 않음</span>}</div>
        </div>
      )}
      {!res ? (
        !err && <div className="empty" role="status">불러오는 중…</div>
      ) : res.items.length === 0 ? (
        <div className="empty">조건에 맞는 예약 실적이 없습니다.</div>
      ) : (
        <div className="tblwrap">
          <table className="tbl">
            <caption className="sr-only">예약 실적 (납부 기한 순)</caption>
            <thead>
              <tr>
                <th scope="col">예약번호</th>
                {sup && <th scope="col">여행사</th>}
                <th scope="col">상품</th>
                <th scope="col">상태</th>
                <th scope="col">이용일 · 인원</th>
                <th scope="col">받은 금액</th>
                <th scope="col">여행사 보유</th>
                <th scope="col">수수료</th>
                <th scope="col">납부 기한</th>
                <th scope="col">납부</th>
              </tr>
            </thead>
            <tbody>
              {res.items.map((b) => (
                <tr key={b.id} className={b.commission.state === "OVERDUE" ? "od" : undefined}>
                  <td><Link className="rowlink" href={`/admin/travel-bookings/${b.id}`} translate="no">{b.bookingNo}</Link></td>
                  {sup && <td>{b.agency.name}</td>}
                  <td>{b.itemTitle || "(제목 없음)"}</td>
                  <td className="nw"><span className={`bd ${BOOKING_STATUS_BD[b.status] ?? ""}`}>{BOOKING_STATUS_KO[b.status]}</span>{b.resultNeeded && <div><span className="bd miss">결과 입력 필요</span></div>}</td>
                  <td className="nw">{b.serviceDate}<div className="fine">{b.people}명</div></td>
                  <td className="money">{won(b.amount)}{b.refundAmount ? <div className="fine">환불 {won(b.refundAmount)}</div> : null}</td>
                  <td className="money">{won(b.keptAmount)}</td>
                  <td className="money"><b>{won(b.commission.due)}</b></td>
                  <td className="nw">{b.commission.due ? b.commission.dueDate : "—"}</td>
                  <td className="nw">
                    <span className={`bd ${COMMISSION_STATE_BD[b.commission.state] ?? ""}`}>{COMMISSION_STATE_KO[b.commission.state]}</span>
                    {b.commission.paid?.on && <div className="fine">{b.commission.paid.on}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {res && <p className="fine">기준일 {res.today} (한국 시간). 금액은 원 단위입니다.</p>}
    </>
  );
}
