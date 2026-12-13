"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { BOOKING_STATUS_BD, BOOKING_STATUS_KO } from "./labels";
import { won } from "./OrderLabels";
import type { BookingView } from "@/server/travel/bookings";
import type { previewBookingCommission } from "@/server/travel/preview";

type Preview = Awaited<ReturnType<typeof previewBookingCommission>>;

const todayKst = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

/**
 * 상담 상세 → 예약 실적 (agency-handled travel inquiries, owner decision 2026-12-09). Without a booking: the 예약 확정
 * form (full prepayment: amount + payment date required). With one: summary + link to the booking page.
 */
export function TravelBookingPanel({
  inquiryId, booking, canRecord, closed, defaults, onCreated,
}: {
  inquiryId: string;
  booking: { id: string; bookingNo: string; status: string; commissionPaid: boolean; commissionPartlyPaid?: boolean } | null;
  canRecord: boolean;
  closed: boolean;
  defaults: { serviceDate: string; people: number | null };
  onCreated: () => void;
}) {
  const [serviceDate, setServiceDate] = useState(defaults.serviceDate);
  const [people, setPeople] = useState(String(defaults.people ?? 1));
  const [amount, setAmount] = useState("");
  const [paid, setPaid] = useState(todayKst());
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const router = useRouter();
  const [preview, setPreview] = useState<{ key: string; p: Preview | null; err: unknown } | null>(null);
  const cleanAmount = amount.replace(/[,\s원]/g, "");
  const peopleN = Number(people);
  const previewKey = /^\d{1,15}$/.test(cleanAmount) && Number(cleanAmount) > 0 && Number.isInteger(peopleN) && peopleN >= 1 && peopleN <= 500 ? `${cleanAmount}|${peopleN}` : "";
  // 플랫폼 수수료 미리 보기 (server: the product's current fee split + VAT setting — nothing is saved)
  useEffect(() => {
    if (booking || !canRecord || closed || !previewKey) return;
    let live = true;
    const h = setTimeout(() => {
      const [a, n] = previewKey.split("|");
      api<Preview>("/api/travel-bookings/preview", { method: "POST", json: { inquiryId, people: Number(n), amount: a } }).then(
        (p) => live && setPreview({ key: previewKey, p, err: null }),
        (e) => live && setPreview({ key: previewKey, p: null, err: e }),
      );
    }, 400);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [booking, canRecord, closed, inquiryId, previewKey]);
  const shown = preview && preview.key === previewKey ? preview : null;

  if (booking) {
    return (
      <>
        <h3>예약 실적</h3>
        <div className="acts-row">
          <span className={`bd ${BOOKING_STATUS_BD[booking.status] ?? ""}`}>{BOOKING_STATUS_KO[booking.status] ?? booking.status}</span>
          <span translate="no">{booking.bookingNo}</span>
          {booking.commissionPaid && <span className="bd approved">수수료 완납</span>}
          {booking.commissionPartlyPaid && <span className="bd pending">수수료 일부 입금</span>}
          <Link className="mini pri" href={`/admin/travel-bookings/${booking.id}`}>예약 실적 보기 →</Link>
        </div>
      </>
    );
  }
  if (!canRecord) return null;
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const b = await api<BookingView>("/api/travel-bookings", {
        method: "POST",
        json: { inquiryId, serviceDate, people: Number(people), amount: amount.replace(/[,\s원]/g, ""), paymentReceivedOn: paid, ...(memo.trim() ? { memo: memo.trim() } : {}) },
      });
      onCreated();
      router.push(`/admin/travel-bookings/${b.id}`);
    } catch (x) {
      setErr(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <h3>예약 확정 (예약 실적 입력)</h3>
      {closed ? (
        <p className="fine">종료된 문의입니다. 예약이 확정되었다면 먼저 &lsquo;상담 중으로&rsquo; 다시 연 뒤 입력하세요.</p>
      ) : (
        <form onSubmit={submit} className="bkform" aria-label="예약 확정 입력">
          <p className="fine" style={{ marginTop: 0 }}>
            고객에게 여행 대금 <b>전액</b>을 받은 뒤 입력합니다. 입력하면 문의가 &lsquo;예약 확정&rsquo;으로 바뀌고, 플랫폼 수수료는 이용일 다음 날까지 납부합니다.
          </p>
          <div className="grid2">
            <label>
              이용일 (실행일)
              <input type="date" required value={serviceDate} onChange={(e) => setServiceDate(e.target.value)} />
            </label>
            <label>
              인원
              <input type="number" min={1} max={500} required value={people} onChange={(e) => setPeople(e.target.value)} />
            </label>
            <label>
              받은 금액 (원, 전액)
              <input inputMode="numeric" required value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="예: 267000" />
            </label>
            <label>
              입금일
              <input type="date" required value={paid} max={todayKst()} onChange={(e) => setPaid(e.target.value)} />
            </label>
          </div>
          <label style={{ marginTop: 6 }}>
            메모 (선택)
            <input value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={1000} placeholder="예: 픽업 호텔, 차량" />
          </label>
          <div className="note" role="status" aria-live="polite" style={{ marginTop: 8 }}>
            <b>플랫폼 수수료 (예상)</b>{" "}
            {!previewKey ? (
              <span className="fine">받은 금액을 입력하면 표시됩니다.</span>
            ) : !shown ? (
              <span className="fine">계산 중…</span>
            ) : shown.p ? (
              <>
                <b className="money">{won(shown.p.due)}</b>{" "}
                <span className="fine">
                  = 수수료 {won(shown.p.commission)}
                  {shown.p.lines.length === 1 && shown.p.lines[0]!.mode === "PCT" && shown.p.lines[0]!.valueBp !== null ? ` (${shown.p.lines[0]!.valueBp / 100}%)` : ""} + 부가세 {won(shown.p.vat)} · 여행사 몫 {won(shown.p.agencyNet)}
                </span>
                <div className="fine">이용 완료 기준 금액입니다. 취소·노쇼가 되면 취소 규정에 따라 다시 계산됩니다.</div>
              </>
            ) : (
              <ErrorBox error={shown.err} />
            )}
          </div>
          <ErrorBox error={err} />
          <button className="mini pri" type="submit" style={{ marginTop: 8 }} disabled={busy || !amount.trim()}>예약 확정 저장</button>
        </form>
      )}
    </>
  );
}
