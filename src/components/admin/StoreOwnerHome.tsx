"use client";

import { useEffect, useState } from "react";
import type { getOwnStore } from "@/server/stores/service";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { STORE_STATUS_BD, STORE_STATUS_KO } from "./labels";
import { StatsPanel } from "./StoreStats";

type Own = Awaited<ReturnType<typeof getOwnStore>>;

/**
 * 내 매장 (STORE role): own profile + numbers for rent / estate / consult inquiries only. The API never returns
 * shop / travel figures for store accounts, and this screen has no place for them.
 */
export function StoreOwnerHome() {
  const [s, setS] = useState<Own | null>(null);
  const [err, setErr] = useState<unknown>(null);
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
          <p className="fine">매장 정보나 계좌가 바뀌면 플랫폼 운영자에게 알려 주세요.</p>
        </section>
      )}
      <section className="asec" aria-labelledby="s-dash">
        <h2 id="s-dash">우리 매장 실적</h2>
        <p className="fine" style={{ marginTop: 0 }}>우리 매장 QR로 들어온 손님의 임대·부동산·상담 문의 기준입니다.</p>
        <StatsPanel url="/api/store/dashboard" />
      </section>
    </>
  );
}
