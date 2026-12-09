"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { BOOKING_STATUS_BD, BOOKING_STATUS_KO } from "./labels";
import type { BookingView } from "@/server/travel/bookings";

const todayKst = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

/**
 * 상담 상세 → 예약 실적 (agency-handled travel inquiries, owner decision 2026-12-09). Without a booking: the 예약 확정
 * form (full prepayment: amount + payment date required). With one: summary + link to the booking page.
 */
export function TravelBookingPanel({
  inquiryId, booking, canRecord, closed, defaults, onCreated,
}: {
  inquiryId: string;
  booking: { id: string; bookingNo: string; status: string; commissionPaid: boolean } | null;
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

  if (booking) {
    return (
      <>
        <h3>예약 실적</h3>
        <div className="acts-row">
          <span className={`bd ${BOOKING_STATUS_BD[booking.status] ?? ""}`}>{BOOKING_STATUS_KO[booking.status] ?? booking.status}</span>
          <span translate="no">{booking.bookingNo}</span>
          {booking.commissionPaid && <span className="bd approved">수수료 납부 확인</span>}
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
          <ErrorBox error={err} />
          <button className="mini pri" type="submit" style={{ marginTop: 8 }} disabled={busy || !amount.trim()}>예약 확정 저장</button>
        </form>
      )}
    </>
  );
}
