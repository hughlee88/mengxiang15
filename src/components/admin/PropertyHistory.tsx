"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatWon } from "@/lib/money";
import type { getProperty } from "@/server/properties/service";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { SCOPE_KO } from "./ImportPanels";
import { STATUS_KO, fmtDateTime } from "./labels";
import { useMe } from "./StaffShell";

type Detail = Awaited<ReturnType<typeof getProperty>>;
type Item = Detail["listings"][number];

function price(i: Item) {
  if (i.dealType === "SALE") return i.sale !== null ? `매매 ${formatWon(i.sale)}` : "";
  return [i.deposit !== null ? `보증금 ${formatWon(i.deposit)}` : "", i.rent !== null ? `월 ${formatWon(i.rent)}` : ""].filter(Boolean).join(" · ");
}

/**
 * 호실 이력: the unit (P-번호), its master listing (★ latest published), the listing history across offices (as the
 * server allows: approved at least once, or own office; ADMIN all) and the other units of the same building.
 */
export function PropertyHistory({ id }: { id: string }) {
  const me = useMe();
  const router = useRouter();
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    api<Detail>(`/api/properties/${id}`).then((x) => live && setD(x), (e) => live && setErr(e));
    return () => {
      live = false;
    };
  }, [id]);
  if (err) return <><ErrorBox error={err} /><Link className="mini" href="/admin">매물 목록으로</Link></>;
  if (!d) return <div className="empty" role="status">불러오는 중…</div>;
  const p = d.property;
  const master = d.listings.find((x) => x.isMaster) ?? null;
  const canOpen = (i: Item) => me.role === "ADMIN" || i.ownOffice;
  const back = () => (window.history.length > 1 ? router.back() : router.push("/admin"));

  return (
    <>
      <div style={{ marginBottom: 10 }}>
        <button className="mini" onClick={back}>← 돌아가기</button>
      </div>
      <h1 style={{ fontSize: 20, margin: "4px 0" }}>
        <span className="lnocol" translate="no">{p.propertyNo}</span> {p.display}
      </h1>
      <p className="fine" style={{ marginTop: 0 }}>호실은 모든 중개사무소가 함께 씁니다. 고객 화면에는 표시되지 않습니다.</p>

      <section className="asec" aria-labelledby="s-unit">
        <h2 id="s-unit">호실 정보</h2>
        <dl className="grid2" style={{ margin: 0 }}>
          {([
            ["호실 번호", p.propertyNo],
            ["기본 주소", p.addrBase],
            ["건물명", p.buildingName || "—"],
            ["동", p.dong ? `${p.dong}동` : "—"],
            ["호", p.ho ? `${p.ho}호` : "—"],
            ["시·도 / 시·군·구", [p.sido, p.sigungu].filter(Boolean).join(" ") || "—"],
            ["같은 건물", p.buildingLabel],
            ["처음 등록", fmtDateTime(p.createdAt)],
          ] as const).map(([k, v]) => (
            <div key={k}>
              <dt className="fine">{k}</dt>
              <dd style={{ margin: 0 }}>{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="asec" aria-labelledby="s-master">
        <h2 id="s-master">★ 호실 대표 자료</h2>
        {master ? (
          <HistoryCard i={master} canOpen={canOpen(master)} />
        ) : p.masterListingId ? (
          <p className="fine">대표 자료가 된 매물이 있지만 이 계정에서는 볼 수 없습니다.</p>
        ) : (
          <p className="fine">아직 공개된 매물이 없어 대표 자료가 없습니다. 이 호실의 매물이 승인(공개)되면 그 매물이 대표 자료가 됩니다.</p>
        )}
      </section>

      <section className="asec" aria-labelledby="s-hist">
        <h2 id="s-hist">매물 이력 ({d.listings.length})</h2>
        {d.listings.length === 0 ? (
          <p className="fine">볼 수 있는 매물이 없습니다.</p>
        ) : (
          <ul className="rawlist">
            {d.listings.map((i) => <HistoryCard key={i.listingId} i={i} canOpen={canOpen(i)} />)}
          </ul>
        )}
        <p className="fine">
          {me.role === "ADMIN"
            ? "운영자는 모든 사무소의 매물을 봅니다."
            : "다른 사무소의 매물은 한 번이라도 공개된 것만 보이고, 그 매물의 상세 화면은 열 수 없습니다. 작성 중인 매물의 '이전 자료 불러오기'에서 자료를 가져올 수 있습니다."}
        </p>
      </section>

      <section className="asec" aria-labelledby="s-units">
        <h2 id="s-units">같은 건물의 다른 호실 ({d.otherUnits.length})</h2>
        {d.otherUnits.length === 0 ? (
          <p className="fine">등록된 다른 호실이 없습니다.</p>
        ) : (
          <div className="tblwrap">
            <table className="tbl">
              <caption className="sr-only">같은 건물의 다른 호실</caption>
              <thead>
                <tr><th scope="col">호실</th><th scope="col">동·호</th><th scope="col">매물</th><th scope="col">대표 자료</th></tr>
              </thead>
              <tbody>
                {d.otherUnits.map((u) => (
                  <tr key={u.id}>
                    <td><Link className="rowlink" href={`/admin/properties/${u.id}`}><span className="lnocol" translate="no">{u.propertyNo}</span></Link></td>
                    <td>{[u.dong ? `${u.dong}동` : "", u.ho ? `${u.ho}호` : ""].filter(Boolean).join(" ") || "—"}</td>
                    <td>{u.listingCount}건</td>
                    <td>{u.masterListingId ? <span className="bd approved">★ 있음</span> : <span className="fine">없음</span>}</td>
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

function HistoryCard({ i, canOpen }: { i: Item; canOpen: boolean }) {
  const pr = price(i);
  return (
    <li className="upcard" style={{ marginTop: 0, gridTemplateColumns: "72px minmax(0,1fr) auto", alignItems: "center" }}>
      {i.coverThumbUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- own /api/media
        <img className="rthumb" style={{ width: 72, height: 72 }} src={i.coverThumbUrl} alt={`${i.listingNo} 대표 사진`} loading="lazy" />
      ) : (
        <span className="rthumb" style={{ width: 72, height: 72 }} aria-hidden="true">사진 없음</span>
      )}
      <div>
        <div>
          {i.isMaster && <b style={{ color: "var(--accent)" }}>★ </b>}
          <span className="lnocol" translate="no">{i.listingNo}</span> <span>{i.officeName}{i.ownOffice ? " (우리 사무소)" : ""}</span>
        </div>
        {pr && <div className="fine">{pr}</div>}
        <div className="badges">
          <span className={`bd ${i.status}`}>{STATUS_KO[i.status] ?? i.status}</span>
          {i.approvedAt && <span className="bd">공개 {fmtDateTime(i.approvedAt)}</span>}
          {!i.approvedAt && <span className="bd">등록 {fmtDateTime(i.createdAt)}</span>}
          {i.hiddenAt && <span className="bd">숨김 {fmtDateTime(i.hiddenAt)}</span>}
          <span className="bd">사진·영상 {i.mediaCount}개</span>
          <span className={`bd ${i.hasPublishedZh ? "pub" : ""}`}>{i.hasPublishedZh ? "중국어 번역 있음" : "중국어 번역 없음"}</span>
          {i.importScope && <span className="bd">불러온 자료 · {SCOPE_KO[i.importScope as "unit" | "building"] ?? i.importScope}</span>}
        </div>
      </div>
      {canOpen ? <Link className="mini" href={`/admin/listings/${i.listingId}`} aria-label={`${i.listingNo} 열기`}>열기</Link> : <span aria-hidden="true" />}
    </li>
  );
}
