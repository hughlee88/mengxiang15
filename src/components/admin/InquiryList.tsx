"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { listInquiries } from "@/server/inquiries/service";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import {
  BOOKING_STATUS_BD, BOOKING_STATUS_KO, CONTRACT_SUB_BD, CONTRACT_SUB_KO, INQ_GROUPS, INQ_KIND_KO, TARGET_TYPE_KO, INQ_STATUS_BD, INQ_STATUS_KO, TOUR_STATUS_KO,
  elapsedKo, fmtClockKst, fmtDateTime, inqStatusKo, minutesSince, stayKo,
} from "./labels";
import { useMe } from "./StaffShell";

type ListResp = Awaited<ReturnType<typeof listInquiries>>;
export type InquiryItem = ListResp["items"][number];
interface Opt { id: string; label: string }

const STATUSES = ["NEW", "CONTACTED", "CONTRACTED", "CLOSED"] as const;
const REFRESH_MS = 60_000;

/** "접수 후 42분 · 미응답" when overdue; first-response info otherwise */
export function ResponseNote({ i, now }: { i: Pick<InquiryItem, "overdue" | "createdAt" | "firstResponseAt" | "status">; now: number }) {
  if (i.overdue) return <span className="bd miss">접수 후 {elapsedKo(minutesSince(i.createdAt, now))} · 미응답</span>;
  if (i.status === "NEW" && !i.firstResponseAt) return <span className="bd pending">접수 후 {elapsedKo(minutesSince(i.createdAt, now))}</span>;
  return null;
}

/**
 * 상담 관리 목록 (HANDOFF 2.4 / 2.6). ADMIN: all; BROKER: own office; INTERPRETER: assigned only (server-side scope).
 * Tabs (2026-12-09): 전체 · 부동산 · 상품 구입 문의 · 기타 문의 (the 종류 select then lists that tab's kinds).
 * Brokers only ever have real-estate inquiries, so they get no tabs.
 * Overdue rows (no first response after inquiry.reminder.minutes) are red. Refreshes every 60 s.
 */
export function InquiryList() {
  const me = useMe();
  const isAdmin = me.role === "ADMIN";
  const isAgency = me.role === "AGENCY";
  const isBroker = me.role === "BROKER";
  /** the first contact is the platform's (2026-12-10) → brokers get no 미응답 banner / filter / red rows */
  const showOverdue = !isBroker;
  /** filters folded on narrow screens (opened on wide screens after mount) */
  const [filtersOpen, setFiltersOpen] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial layout: open on wide screens only
    if (window.matchMedia("(min-width: 700px)").matches) setFiltersOpen(true);
  }, []);
  const [resultMissing, setResultMissing] = useState(false);
  const [missingDays, setMissingDays] = useState<number | null>(null);
  const [statuses, setStatuses] = useState<string[]>([]);
  const [overdue, setOverdue] = useState(false);
  const [group, setGroup] = useState<(typeof INQ_GROUPS)[number]["key"]>("");
  const [kind, setKind] = useState("");
  const [noText, setNoText] = useState("");
  const [no, setNo] = useState("");
  const [storeId, setStoreId] = useState("");
  const [interp, setInterp] = useState("");
  const [stores, setStores] = useState<Opt[]>([]);
  const [interps, setInterps] = useState<Opt[]>([]);
  const [items, setItems] = useState<InquiryItem[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [reminder, setReminder] = useState<number | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [now, setNow] = useState(() => Date.now());
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);

  useEffect(() => {
    if (!isAdmin) return;
    api<{ items: { id: string; code: string; name: string }[] }>("/api/admin/stores?take=200").then(
      (d) => setStores(d.items.map((s) => ({ id: s.id, label: `${s.code} ${s.name}` }))),
      () => {},
    );
    api<{ items: { id: string; name: string | null; email: string | null; status: string }[] }>("/api/admin/users?role=INTERPRETER&take=50").then(
      (d) => setInterps(d.items.map((u) => ({ id: u.id, label: `${u.name ?? u.email ?? u.id}${u.status !== "ACTIVE" ? " (비활성)" : ""}` }))),
      () => {},
    );
  }, [isAdmin]);

  const query = useCallback(
    (cursor?: string) => {
      const qs = new URLSearchParams();
      if (statuses.length) qs.set("status", statuses.join(","));
      if (overdue) qs.set("overdue", "1");
      if (resultMissing) qs.set("resultMissing", "1");
      if (group) qs.set("group", group);
      if (kind) qs.set("kind", kind);
      if (no.trim()) qs.set("listingNo", no.trim());
      if (isAdmin && storeId) qs.set("storeId", storeId);
      if (isAdmin && interp) qs.set("interpreterId", interp);
      if (cursor) qs.set("cursor", cursor);
      return qs;
    },
    [statuses, overdue, resultMissing, group, kind, no, storeId, interp, isAdmin],
  );

  const load = useCallback(
    async (cursor?: string) => {
      try {
        const d = await api<ListResp>(`/api/inquiries?${query(cursor)}`);
        setItems((prev) => (cursor && prev ? [...prev, ...d.items] : d.items));
        setNext(d.nextCursor);
        setReminder(d.reminderMinutes);
        setMissingDays(d.resultMissingDays);
        setErr(null);
        setNow(Date.now());
        if (!cursor) setUpdatedAt(Date.now());
      } catch (e) {
        setErr(e);
        if (!cursor) setItems((p) => p ?? []);
      }
    },
    [query],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch for the current filters
    load();
    const h = setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, REFRESH_MS);
    return () => clearInterval(h);
  }, [load]);

  const toggleStatus = (s: string) => setStatuses((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));
  const overdueCount = items?.filter((i) => i.overdue).length ?? 0;
  const showTabs = me.role !== "BROKER" && !isAgency;
  // brokers only ever have real-estate inquiries → only those kinds
  const tabKinds: readonly string[] = isBroker
    ? INQ_GROUPS.find((g) => g.key === "estate")!.kinds
    : INQ_GROUPS.find((g) => g.key === group)?.kinds.length
      ? INQ_GROUPS.find((g) => g.key === group)!.kinds
      : INQ_GROUPS.flatMap((g) => g.kinds);
  // interpreters filter by the tabs only (no second 종류 dropdown)
  const showKindSelect = me.role !== "INTERPRETER";
  const activeFilters = [no, kind, isAdmin && storeId, isAdmin && interp].filter(Boolean).length;

  return (
    <>
      <div className="row" style={{ marginBottom: 8 }}>
        <h1 style={{ fontSize: 20, margin: 0 }}>{isAgency ? "예약 문의" : "상담 관리"}</h1>
        {isAdmin && overdueCount > 0 && !overdue && (
          <button type="button" className="mini" style={{ color: "var(--errInk)", borderColor: "var(--errInk)" }} onClick={() => setOverdue(true)}>
            미응답 {overdueCount}건 →
          </button>
        )}
        <span className="fine" role="status" aria-live="polite">
          {updatedAt ? `${fmtClockKst(updatedAt)} 기준 · 1분마다 새로고침` : ""}
        </span>
      </div>
      <p className="fine" style={{ marginTop: 0 }}>
        {me.role === "INTERPRETER" ? "배정받은 문의만 보입니다. " : me.role === "BROKER" ? "우리 사무소 매물의 문의만 보입니다. 고객 첫 연락은 플랫폼 상담원(梦想15分钟 공식 위챗)이 하니, 고객에게 먼저 연락하지 마세요. " : ""}
        {isAgency
          ? `우리 여행사 여행 상품의 예약 문의만 보입니다. 고객에게 위챗·전화로 직접 연락하고, 예약이 확정되면 문의 화면에서 예약 실적을 입력하세요. 접수 후 ${reminder ?? 15}분이 지나도 첫 연락 기록이 없으면 빨간색으로 표시하고 여행사와 운영자에게 다시 알립니다.`
          : showOverdue ? `접수 후 ${reminder ?? 15}분이 지나도 첫 연락이 없으면 빨간색으로 표시하고 운영자에게 다시 알립니다.` : ""}
        {isAdmin && missingDays !== null ? ` 여행사 여행 문의가 접수일·여행일 중 늦은 날로부터 ${missingDays}일이 지나도 예약 실적·종료 기록이 없으면 '결과 미입력'으로 표시합니다.` : ""}
      </p>

      {showTabs && (
        <div className="tabs2" role="group" aria-label="문의 분류">
          {INQ_GROUPS.map((g) => (
            <button
              key={g.key || "all"} type="button" className="tab2" aria-pressed={group === g.key}
              onClick={() => {
                setGroup(g.key);
                setKind("");
              }}
            >
              {g.label}
            </button>
          ))}
        </div>
      )}

      <div className="chips2" role="group" aria-label="상태">
        <button type="button" className="pill" aria-pressed={statuses.length === 0} onClick={() => setStatuses([])}>전체</button>
        {STATUSES.map((s) => (
          <button key={s} type="button" className="pill" aria-pressed={statuses.includes(s)} onClick={() => toggleStatus(s)}>{(isAgency ? TOUR_STATUS_KO : INQ_STATUS_KO)[s]}</button>
        ))}
        {showOverdue && (
          <button type="button" className="pill od" aria-pressed={overdue} onClick={() => setOverdue((v) => !v)}>
            미응답만{overdue && items ? ` (${items.length})` : ""}
          </button>
        )}
        {isAdmin && (
          <button type="button" className="pill od" aria-pressed={resultMissing} onClick={() => setResultMissing((v) => !v)}>
            여행 결과 미입력{resultMissing && items ? ` (${items.length})` : ""}
          </button>
        )}
      </div>

      {!isAgency && <details className="inq-filters" open={filtersOpen} onToggle={(e) => setFiltersOpen(e.currentTarget.open)}>
      <summary>{filtersOpen ? "▾" : "▸"} 검색·필터{activeFilters ? ` (${activeFilters}개 적용 중)` : ""}</summary>
      <form
        className="filters"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setNo(noText);
        }}
      >
        <label htmlFor="iq-no" style={{ flex: "1 1 180px" }}>
          물건 번호 · 고객 접수 번호
          <input id="iq-no" type="search" value={noText} onChange={(e) => setNoText(e.target.value)} placeholder="예: R-00012, 12, Q-AB12CD" maxLength={20} />
        </label>
        <button className="mini pri" type="submit">검색</button>
        {no && <button className="mini" type="button" onClick={() => { setNoText(""); setNo(""); }}>지우기</button>}
        {showKindSelect && (
          <label>
            종류
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">전체</option>
              {tabKinds.map((k) => <option key={k} value={k}>{INQ_KIND_KO[k]}</option>)}
            </select>
          </label>
        )}
        {isAdmin && (
          <>
            <label>
              귀속 매장
              <select value={storeId} onChange={(e) => setStoreId(e.target.value)}>
                <option value="">전체</option>
                {stores.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </label>
            <label>
              통역원
              <select value={interp} onChange={(e) => setInterp(e.target.value)}>
                <option value="">전체</option>
                <option value="none">미배정</option>
                {interps.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
              </select>
            </label>
          </>
        )}
      </form>
      </details>}

      <ErrorBox error={err} />
      {items === null ? (
        <div className="empty" role="status">불러오는 중…</div>
      ) : items.length === 0 ? (
        <div className="empty">조건에 맞는 문의가 없습니다.</div>
      ) : (
        <>
          {showOverdue && !isAdmin && overdueCount > 0 && !overdue && <p className="missing" role="note">미응답 {overdueCount}건이 있습니다 (빨간 줄).</p>}
          <div className="tblwrap">
            <table className="tbl inq-tbl">
              <caption className="sr-only">문의 목록 (최신순)</caption>
              <thead>
                <tr>
                  <th scope="col">상태</th>
                  <th scope="col">접수 시각</th>
                  <th scope="col">대상 (물건 번호·상품)</th>
                  <th scope="col">종류</th>
                  <th scope="col">인원 / 기간</th>
                  {isAdmin && <th scope="col">매장</th>}
                  {!isAgency && <th scope="col">통역원</th>}
                  <th scope="col">{isAgency ? "예약 실적" : "계약·예약 실적"}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.id} className={showOverdue && i.overdue ? "od" : undefined}>
                    <td className="st">
                      <span className="badges" style={{ marginTop: 0 }}>
                        <span className={`bd ${INQ_STATUS_BD[i.status] ?? ""}`}>{inqStatusKo(i, i.status)}</span>
                        {i.consultedAt && <span className="bd">상담 진행</span>}
                      </span>
                    </td>
                    <td>
                      <Link href={`/admin/inquiries/${i.id}`} className="rowlink">{fmtDateTime(i.createdAt)}</Link>
                      {showOverdue && <div><ResponseNote i={i} now={now} /></div>}
                    </td>
                    <td>
                      {i.listing ? (
                        <>
                          <span className="lnocol" translate="no">{i.listing.listingNo}</span>
                          <div className="fine">{i.listing.title || "(제목 없음)"}</div>
                        </>
                      ) : i.target ? (
                        <>
                          <span className="bd">{TARGET_TYPE_KO[i.target.type] ?? i.target.type}</span>
                          <div className="fine">{i.target.title || "(제목 없음)"}</div>
                        </>
                      ) : (
                        <span className="fine">—</span>
                      )}
                      <div className="fine" translate="no">
                        {i.wechatIdMasked ? `위챗 ${i.wechatIdMasked}` : i.hasPhone ? "전화로 연락 (위챗 없음)" : ""}
                      </div>
                    </td>
                    <td className="nw">{INQ_KIND_KO[i.kind] ?? i.kind}</td>
                    <td>
                      {i.people ? `${i.people}명` : ""}
                      {i.overPeople && <span className="bd miss">권장 초과</span>}
                      <div className="fine">{i.kind === "TOUR" ? (i.moveIn ? `여행일 ${i.moveIn}` : "") : `${stayKo(i)}${i.moveIn ? ` · ${i.moveIn}~` : ""}`}</div>
                    </td>
                    {isAdmin && <td>{i.store ? <><span translate="no">{i.store.code}</span> <span className="fine">{i.store.name}</span></> : <span className="fine">없음</span>}</td>}
                    {!isAgency && <td>{i.interpreter ? i.interpreter.name || "통역원" : <span className="fine">미배정</span>}</td>}
                    <td>
                      {i.agency && isAdmin && <div className="fine">여행사 {i.agency.name}</div>}
                      {i.booking ? (
                        <span className={`bd ${BOOKING_STATUS_BD[i.booking.status] ?? ""}`}>
                          {BOOKING_STATUS_KO[i.booking.status] ?? i.booking.status} · <span translate="no">{i.booking.bookingNo}</span>
                        </span>
                      ) : i.resultMissing ? (
                        <span className="bd miss">결과 미입력</span>
                      ) : i.contractSubmission ? (
                        <span className={`bd ${CONTRACT_SUB_BD[i.contractSubmission.status] ?? ""}`}>
                          {CONTRACT_SUB_KO[i.contractSubmission.status] ?? i.contractSubmission.status}
                          {i.contractSubmission.payable ? " · 지급 대상" : ""}
                        </span>
                      ) : (
                        <span className="fine">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {next && <button className="mini" style={{ marginTop: 12 }} onClick={() => load(next)}>더 보기</button>}
        </>
      )}
    </>
  );
}
