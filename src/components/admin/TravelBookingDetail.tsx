"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { getBooking } from "@/server/travel/bookings";
import { api, ApiErr } from "./api";
import { ErrorBox } from "./ErrorBox";
import { won } from "./OrderLabels";
import {
  BOOKING_STATUS_BD, BOOKING_STATUS_KO, COMMISSION_BASIS_KO, COMMISSION_METHOD_KO, COMMISSION_STATE_BD, COMMISSION_STATE_KO, ROLE_KO, fmtDateTime,
} from "./labels";
import { useMe } from "./StaffShell";

type D = Awaited<ReturnType<typeof getBooking>>;
const todayKst = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const digits = (v: string) => v.replace(/[,\s원]/g, "");

const ACTION_KO: Record<string, string> = {
  "travel_booking.create": "예약 확정 입력",
  "travel_booking.update": "내용 수정",
  "travel_booking.status.completed": "이용 완료",
  "travel_booking.status.no_show": "노쇼",
  "travel_booking.status.cancelled": "취소",
  "travel_booking.status.confirmed": "예약 확정으로 되돌림",
  "travel_booking.commission.paid": "수수료 수령 기록",
  "travel_booking.commission.unpaid": "수수료 수령 기록 취소",
};

/**
 * 예약 실적 상세: amounts, refund policy (frozen), commission breakdown and due date, edit form, status actions
 * (이용 완료 / 노쇼 / 취소), ADMIN: refund override, commission received, corrections with reason; change history.
 */
export function TravelBookingDetail({ id }: { id: string }) {
  const me = useMe();
  const sup = me.permissions.includes("travel_booking:supervise");
  const [d, setD] = useState<D | null>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<{ serviceDate: string; people: string; amount: string; paymentReceivedOn: string; memo: string; reason: string } | null>(null);
  const [cancel, setCancel] = useState<{ cancelledOn: string; reason: string; override: string; overrideReason: string } | null>(null);
  const [pay, setPay] = useState<{ paidOn: string; amount: string; method: string; reference: string } | null>(null);
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    try {
      setD(await api<D>(`/api/travel-bookings/${id}`));
      setLoadErr(null);
    } catch (e) {
      setLoadErr(e);
    }
  }, [id]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
  }, [load]);

  async function act(label: string, fn: () => Promise<D>) {
    setErr(null);
    setOk(null);
    setBusy(true);
    try {
      setD(await fn());
      setOk(label);
      setEdit(null);
      setCancel(null);
      setPay(null);
      setReason("");
      return true;
    } catch (e) {
      setErr(e);
      if (e instanceof ApiErr && e.code === "STATUS_CHANGED") await load();
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (loadErr) {
    return (
      <>
        <ErrorBox error={loadErr instanceof ApiErr && loadErr.status === 404 ? new Error("예약 실적을 찾을 수 없거나 볼 권한이 없습니다.") : loadErr} />
        <Link className="mini" href="/admin/travel-bookings">← 예약 실적 목록</Link>
      </>
    );
  }
  if (!d) return <div className="empty" role="status">불러오는 중…</div>;
  const c = d.commission;
  const paidAfter = sup && !!c.paid;
  const status = (to: string, label: string, extra: Record<string, unknown> = {}) =>
    act(label, () => api(`/api/travel-bookings/${id}/status`, { method: "POST", json: { to, ...extra, ...(paidAfter || to === "CONFIRMED" ? { reason: reason.trim() } : {}) } }));

  return (
    <>
      <p className="acts-row" style={{ margin: "0 0 10px" }}>
        <Link className="mini" href="/admin/travel-bookings">← 예약 실적 목록</Link>
        <Link className="mini" href={`/admin/inquiries/${d.inquiryId}`}>이 예약의 문의 보기</Link>
      </p>
      <h1 style={{ fontSize: 20, margin: "0 0 4px" }}>
        <span translate="no">{d.bookingNo}</span> <span className={`bd ${BOOKING_STATUS_BD[d.status] ?? ""}`}>{BOOKING_STATUS_KO[d.status]}</span>{" "}
        <span className={`bd ${COMMISSION_STATE_BD[c.state] ?? ""}`}>{COMMISSION_STATE_KO[c.state]}</span>
      </h1>
      <div className="fine">{d.itemTitle || "(제목 없음)"} · {d.agency.name} · 예약 확정 {fmtDateTime(d.confirmedAt)}</div>
      {d.locked && <p className="msg-ok">수수료 납부가 확인되어 더 이상 고칠 수 없습니다. 정정이 필요하면 운영자에게 요청하세요.</p>}
      {c.mismatch && <p className="warn" style={{ margin: "8px 0" }}>납부 기록 금액({won(c.paid?.amount)})과 현재 수수료({won(c.due)})가 다릅니다. 차액을 정산하세요.</p>}
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      <ErrorBox error={err} />

      <div className="side" style={{ marginTop: 12 }}>
        <section className="asec" aria-labelledby="b-sum">
          <h2 id="b-sum">예약 내용</h2>
          <dl className="kv">
            <dt>이용일 (실행일)</dt><dd>{d.serviceDate}</dd>
            <dt>인원</dt><dd>{d.people}명</dd>
            <dt>받은 금액 (전액 선결제)</dt><dd><b className="money">{won(d.amount)}</b> <span className="fine">입금일 {d.paymentReceivedOn}</span></dd>
            {d.status === "CANCELLED" && (
              <>
                <dt>취소</dt><dd>{d.cancelledOn} · {d.cancelReason}</dd>
                <dt>고객 환불</dt>
                <dd className="money">{won(d.refundAmount)}{d.refundOverrideReason ? <div className="fine">운영자 예외: {d.refundOverrideReason}</div> : <div className="fine">취소 규정 적용</div>}</dd>
              </>
            )}
            {d.status === "NO_SHOW" && (<><dt>노쇼</dt><dd>{fmtDateTime(d.noShowAt)} · 환불 없음</dd></>)}
            {d.status === "COMPLETED" && (<><dt>이용 완료</dt><dd>{fmtDateTime(d.completedAt)}</dd></>)}
            <dt>여행사 보유 금액</dt><dd className="money">{won(d.keptAmount)}</dd>
            {d.memo && (<><dt>메모</dt><dd className="pre">{d.memo}</dd></>)}
          </dl>
          <h3>취소·환불 규정 (예약 확정 시점 고정)</h3>
          <ul className="hist">{d.policy.textKo.map((l) => <li key={l}>{l}</li>)}</ul>
          <p className="fine">취소·노쇼로 여행사가 갖는 금액은 플랫폼 {d.policy.forfeitPlatformBp / 100}% (+부가세) · 여행사 {100 - d.policy.forfeitPlatformBp / 100}%로 나눕니다.</p>
        </section>

        <section className="asec" aria-labelledby="b-com">
          <h2 id="b-com">플랫폼 수수료</h2>
          <dl className="kv">
            <dt>계산 기준</dt><dd>{COMMISSION_BASIS_KO[c.basis] ?? c.basis}</dd>
            <dt>기준 금액</dt><dd className="money">{won(c.base)}</dd>
          </dl>
          {c.lines.length > 0 && (
            <div className="tblwrap" style={{ marginTop: 8 }}>
              <table className="tbl">
                <thead><tr><th scope="col">받는 쪽</th><th scope="col">방식</th><th scope="col">금액</th><th scope="col">부가세</th></tr></thead>
                <tbody>
                  {/* the agency does not see 0원 rows (e.g. QR매장 0%) nor where an unassigned share went (internal) */}
                  {c.lines.filter((l) => sup || l.agency || l.amount !== 0 || l.vatAmount !== 0).map((l, k) => (
                    <tr key={k}>
                      <td>{l.partyName}{l.agency ? <span className="fine"> (여행사 몫)</span> : null}{sup && l.note === "UNRESOLVED_TO_PLATFORM" ? <div className="fine">받을 곳 없음 → 플랫폼</div> : null}</td>
                      <td className="fine">{l.agency ? "나머지" : l.mode === "PCT" && l.valueBp !== null ? `${l.valueBp / 100}%` : l.mode === "FIXED" ? "정액" : "—"}{l.capped ? " · 상한 적용" : ""}</td>
                      <td className="money">{won(l.amount)}</td>
                      <td className="money">{l.vatAmount ? won(l.vatAmount) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <dl className="kv" style={{ marginTop: 8 }}>
            <dt>여행사가 납부할 수수료</dt><dd><b className="money" style={{ fontSize: 18 }}>{won(c.due)}</b> <span className="fine">(부가세 포함)</span></dd>
            <dt>납부 기한</dt>
            <dd>
              {c.state === "PROVISIONAL" ? <span className="fine">결과(이용 완료·노쇼·취소)를 입력하면 확정됩니다. 지금 금액은 예상입니다.</span> : c.due ? c.dueDate : "—"}{" "}
              {c.state === "OVERDUE" && <span className="bd miss">기한 지남</span>}
              {d.resultNeeded && <span className="bd miss">결과 입력 필요</span>}
            </dd>
            <dt>납부</dt>
            <dd>
              {c.paid ? (
                <>{c.paid.on} · {won(c.paid.amount)} · {COMMISSION_METHOD_KO[c.paid.method ?? ""] ?? c.paid.method}{c.paid.reference ? ` · ${c.paid.reference}` : ""}</>
              ) : (
                <span className="fine">{c.due ? "운영자 확인 전" : "납부할 수수료 없음"}</span>
              )}
            </dd>
          </dl>
          {!sup && c.due > 0 && !c.paid && <p className="warn" style={{ margin: "8px 0" }}>{d.bankGuidance}</p>}
          {d.can.markPaid && !pay && <button className="mini pri" disabled={busy} onClick={() => setPay({ paidOn: todayKst(), amount: String(c.due), method: "TRANSFER", reference: "" })}>수수료 수령 기록</button>}
          {pay && (
            <form
              className="bkform" aria-label="수수료 수령 기록"
              onSubmit={(e) => {
                e.preventDefault();
                act("수수료 수령을 기록했습니다.", () => api(`/api/admin/travel-bookings/${id}/commission-paid`, { method: "POST", json: { paidOn: pay.paidOn, amount: digits(pay.amount), method: pay.method, ...(pay.reference.trim() ? { reference: pay.reference.trim() } : {}) } }));
              }}
            >
              <div className="grid2">
                <label>수령일<input type="date" required max={todayKst()} value={pay.paidOn} onChange={(e) => setPay({ ...pay, paidOn: e.target.value })} /></label>
                <label>금액 (전액)<input inputMode="numeric" required value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></label>
                <label>방법<select value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>{Object.entries(COMMISSION_METHOD_KO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
                <label>참조 (입금자명·거래번호)<input value={pay.reference} maxLength={200} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></label>
              </div>
              <div className="acts-row" style={{ marginTop: 8 }}>
                <button className="mini pri" type="submit" disabled={busy}>저장</button>
                <button className="mini" type="button" onClick={() => setPay(null)}>닫기</button>
              </div>
            </form>
          )}
        </section>
      </div>

      {(d.can.edit || d.can.reopen || d.can.unpay) && (
        <section className="asec" aria-labelledby="b-act">
          <h2 id="b-act">처리</h2>
          {(paidAfter || d.can.reopen) && (
            <label style={{ maxWidth: 520 }}>
              사유 {paidAfter ? "(납부 후 정정 · 필수)" : "(되돌리기·기록 취소에 필요)"}
              <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="예: 여행사 요청으로 인원 정정" />
            </label>
          )}
          <div className="acts-row" style={{ marginTop: 8 }}>
            {d.can.edit && !edit && (
              <button className="mini" disabled={busy} onClick={() => setEdit({ serviceDate: d.serviceDate, people: String(d.people), amount: String(d.amount), paymentReceivedOn: d.paymentReceivedOn, memo: d.memo, reason: "" })}>
                내용 수정
              </button>
            )}
            {d.can.complete && <button className="mini pri" disabled={busy} onClick={() => status("COMPLETED", "이용 완료로 바꿨습니다.")}>이용 완료</button>}
            {d.can.noShow && (
              <button className="mini" disabled={busy} onClick={() => window.confirm("고객이 연락 없이 오지 않았나요? 노쇼는 환불 없이 처리됩니다.") && status("NO_SHOW", "노쇼로 처리했습니다.")}>노쇼</button>
            )}
            {d.can.cancel && !cancel && <button className="mini acc" disabled={busy} onClick={() => setCancel({ cancelledOn: todayKst(), reason: "", override: "", overrideReason: "" })}>취소 처리</button>}
            {d.can.reopen && <button className="mini" disabled={busy || reason.trim().length < 2} onClick={() => status("CONFIRMED", "예약 확정으로 되돌렸습니다.")}>예약 확정으로 되돌리기</button>}
            {d.can.unpay && <button className="mini" disabled={busy || reason.trim().length < 2} onClick={() => act("수수료 수령 기록을 취소했습니다.", () => api(`/api/admin/travel-bookings/${id}/commission-unpaid`, { method: "POST", json: { reason: reason.trim() } }))}>수수료 수령 기록 취소</button>}
          </div>
          {!d.can.complete && d.status === "CONFIRMED" && <p className="fine">이용 완료·노쇼는 이용일({d.serviceDate})부터 처리할 수 있습니다.</p>}

          {edit && (
            <form
              className="bkform" aria-label="예약 실적 수정" style={{ marginTop: 10 }}
              onSubmit={(e) => {
                e.preventDefault();
                act("저장했습니다.", () =>
                  api(`/api/travel-bookings/${id}`, {
                    method: "PATCH",
                    json: { serviceDate: edit.serviceDate, people: Number(edit.people), amount: digits(edit.amount), paymentReceivedOn: edit.paymentReceivedOn, memo: edit.memo, ...(paidAfter ? { reason: reason.trim() } : {}) },
                  }),
                );
              }}
            >
              <div className="grid2">
                <label>이용일<input type="date" required value={edit.serviceDate} onChange={(e) => setEdit({ ...edit, serviceDate: e.target.value })} /></label>
                <label>인원<input type="number" min={1} max={500} required value={edit.people} onChange={(e) => setEdit({ ...edit, people: e.target.value })} /></label>
                <label>받은 금액 (원, 전액)<input inputMode="numeric" required value={edit.amount} onChange={(e) => setEdit({ ...edit, amount: e.target.value })} /></label>
                <label>입금일<input type="date" required max={todayKst()} value={edit.paymentReceivedOn} onChange={(e) => setEdit({ ...edit, paymentReceivedOn: e.target.value })} /></label>
              </div>
              <label style={{ marginTop: 6 }}>메모<input value={edit.memo} maxLength={1000} onChange={(e) => setEdit({ ...edit, memo: e.target.value })} /></label>
              <div className="acts-row" style={{ marginTop: 8 }}>
                <button className="mini pri" type="submit" disabled={busy}>저장</button>
                <button className="mini" type="button" onClick={() => setEdit(null)}>닫기</button>
              </div>
            </form>
          )}

          {cancel && (
            <form
              className="bkform" aria-label="취소 처리" style={{ marginTop: 10 }}
              onSubmit={(e) => {
                e.preventDefault();
                const extra: Record<string, unknown> = { cancelledOn: cancel.cancelledOn, reason: cancel.reason.trim() };
                if (sup && cancel.override.trim()) extra.refundOverride = { amount: digits(cancel.override), reason: cancel.overrideReason.trim() };
                act("취소로 처리했습니다.", () => api(`/api/travel-bookings/${id}/status`, { method: "POST", json: { to: "CANCELLED", ...extra } }));
              }}
            >
              <p className="fine" style={{ marginTop: 0 }}>환불액은 취소일과 이용일의 차이(한국 날짜)로 규정에 따라 자동 계산됩니다. 이용일이 지난 뒤에는 취소가 아니라 노쇼로 처리합니다.</p>
              <div className="grid2">
                <label>취소일<input type="date" required max={todayKst() < d.serviceDate ? todayKst() : d.serviceDate} value={cancel.cancelledOn} onChange={(e) => setCancel({ ...cancel, cancelledOn: e.target.value })} /></label>
                <label>취소 사유<input required minLength={2} maxLength={500} value={cancel.reason} onChange={(e) => setCancel({ ...cancel, reason: e.target.value })} placeholder="예: 고객 일정 변경" /></label>
                {sup && (
                  <>
                    <label>환불액 예외 (운영자, 선택)<input inputMode="numeric" value={cancel.override} onChange={(e) => setCancel({ ...cancel, override: e.target.value })} placeholder="비우면 규정대로" /></label>
                    <label>예외 사유<input maxLength={500} value={cancel.overrideReason} onChange={(e) => setCancel({ ...cancel, overrideReason: e.target.value })} disabled={!cancel.override.trim()} /></label>
                  </>
                )}
              </div>
              <div className="acts-row" style={{ marginTop: 8 }}>
                <button className="mini acc" type="submit" disabled={busy || cancel.reason.trim().length < 2}>취소 저장</button>
                <button className="mini" type="button" onClick={() => setCancel(null)}>닫기</button>
              </div>
            </form>
          )}
        </section>
      )}

      <section className="asec" aria-labelledby="b-hist">
        <h2 id="b-hist">변경 이력</h2>
        <ol className="hist">
          {d.history.map((h, k) => (
            <li key={k}>
              <span className="fine">{fmtDateTime(h.at)}</span> <b>{ACTION_KO[h.action] ?? h.action}</b>{" "}
              <span className="fine">· {h.by ? `${h.by.name || ""} (${ROLE_KO[h.by.role ?? ""] ?? h.by.role})` : "시스템"}{h.reason ? ` · ${h.reason}` : ""}</span>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
