"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { getOwnStore } from "@/server/stores/service";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { STORE_STATUS_BD, STORE_STATUS_KO } from "./labels";
import { SettlementOwn } from "./SettlementOwn";
import { PeriodPicker, StatsPanel, periodFor, type Period } from "./StoreStats";

type Own = Awaited<ReturnType<typeof getOwnStore>>;

/**
 * 내 매장 (STORE role): own profile + numbers for rent / estate / consult inquiries only. The API never returns
 * shop / travel figures for store accounts, and this screen has no place for them.
 */
export function StoreOwnerHome() {
  const [s, setS] = useState<Own | null>(null);
  const [err, setErr] = useState<unknown>(null);
  /** one period for both 실적 and 정산 below */
  const [p, setP] = useState<Period>(() => periodFor("this"));
  useEffect(() => {
    api<Own>("/api/store/me").then(setS, setErr);
  }, []);
  return (
    <>
      <h1 style={{ fontSize: 20, margin: "0 0 10px" }}>내 매장</h1>
      <ErrorBox error={err} />
      {s && (
        <section className="asec" aria-labelledby="s-me">
          <div className="stcell" style={{ minHeight: 0 }}>
            {s.photoThumbUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- own public store photo
              <img src={s.photoThumbUrl} alt={`${s.name} 매장 사진`} />
            ) : (
              <span className="noph" aria-hidden="true">{s.name.slice(0, 1)}</span>
            )}
            <span>
              <h2 id="s-me" style={{ margin: 0 }}>
                <span className="lnocol" translate="no">{s.code}</span> {s.name}
              </h2>
              <span className={`bd ${STORE_STATUS_BD[s.status] ?? ""}`}>{STORE_STATUS_KO[s.status] ?? s.status}</span>
            </span>
          </div>
          <dl className="kv" style={{ marginTop: 10 }}>
            <dt>주소</dt><dd>{s.addr || "—"}</dd>
            <dt>업종</dt><dd>{s.industry || "—"}</dd>
            <dt>대표자</dt><dd>{s.ownerName || "—"}</dd>
            <dt>연락처</dt><dd>{s.phone || "—"}</dd>
            <dt>정산 계좌</dt><dd>{s.bankName} <span translate="no">{s.bankAccountMasked}</span> {s.accountHolder}</dd>
          </dl>
          <p className="fine">매장 정보나 계좌가 바뀌면 <Link href="/admin/my-info">내 정보</Link>에서 변경을 요청하세요. 운영자가 승인하면 반영됩니다.</p>
        </section>
      )}
      <section className="asec" aria-labelledby="s-period">
        <h2 id="s-period" className="sr-only">조회 기간</h2>
        <PeriodPicker value={p} onChange={setP} />
        <p className="fine" style={{ margin: 0 }}>조회 기간 {p.from} ~ {p.to} · 아래 실적과 정산에 함께 적용됩니다.</p>
      </section>
      <section className="asec" aria-labelledby="s-dash">
        <h2 id="s-dash">우리 매장 실적</h2>
        <p className="fine" style={{ marginTop: 0 }}>
          우리 매장 QR로 들어온 손님의 임대·부동산·상담 문의 기준입니다. 숫자마다 세는 날짜가 다릅니다: 계약 수는 <b>계약 확인일 기준</b>,
          인센티브 금액은 <b>광고료 전액 입금이 확인된 달 기준</b>(그 전 건은 계약일)입니다. 그래서 같은 기간이라도 계약 수와 인센티브 건이 다를 수 있습니다.
        </p>
        <StatsPanel url="/api/store/dashboard" period={p} />
      </section>
      <SettlementOwn
        url="/api/store/settlement"
        period={p}
        title="우리 매장 정산"
        intro="광고료 전액 입금이 확인된 달 기준(그 전 건은 계약일): 우리 매장으로 귀속된 손님이 임대·부동산 계약을 하면 중개사가 내는 광고료 중 매장 몫이 정산됩니다. 계약 확인 후 '예상', 광고료가 모두 입금되면 '지급 대상', 지급하면 '지급 완료'로 바뀝니다."
      />
    </>
  );
}
