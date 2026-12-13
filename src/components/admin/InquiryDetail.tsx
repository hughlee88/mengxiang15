"use client";

import { inquiryRef } from "@/lib/inquiry-ref";
import { ro } from "@/lib/josa";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { getInquiry } from "@/server/inquiries/service";
import { api, ApiErr } from "./api";
import { ErrorBox } from "./ErrorBox";
import { CopyNo } from "./CopyNo";
import { ResponseNote } from "./InquiryList";
import {
  ATTR_METHOD_KO, CONTRACT_CLOSE_CONFIRM, CONTRACT_SUB_BD, CONTRACT_SUB_KO, INQ_KIND_KO, TARGET_ADMIN_URL, TARGET_TYPE_KO, INQ_STATUS_BD, INQ_TO_KO, LANG_KO, STORE_STATUS_KO,
  TOUR_TO_KO, fmtDateTime, inqStatusKo, stayKo,
} from "./labels";
import { TravelBookingPanel } from "./TravelBookingPanel";
import { useMe } from "./StaffShell";
import { FIND_PICKUP_KO } from "@/lib/find-request";
import { PARTNER_SECTORS, type PartnerSector } from "@/lib/partnership";
import { SHOP_CATEGORIES, type ShopCategory } from "@/lib/content-fields";
import { CONSENT_TEXT_KO, isConsentTextId } from "@/lib/consent-texts";

type Detail = Awaited<ReturnType<typeof getInquiry>>;
type StoreRef = { id: string; code: string; name: string; status: string } | null;
interface Opt { id: string; label: string }

/** wall clock for the "접수 후 N분" badge (outside render) */
const clock = () => Date.now();

const storeLabel = (s: StoreRef) => (s ? `${s.code} ${s.name}${s.status && s.status !== "ACTIVE" ? ` (${STORE_STATUS_KO[s.status] ?? s.status})` : ""}` : "귀속 없음");

function CopyText({ value, label }: { value: string; label: string }) {
  const [msg, setMsg] = useState<string | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setMsg("복사했습니다");
    } catch {
      setMsg("복사하지 못했습니다 · 길게 눌러 복사하세요");
    }
    setTimeout(() => setMsg(null), 2500);
  }
  return (
    <span className="acts-row" style={{ gap: 6 }}>
      <b translate="no" style={{ fontSize: 17, userSelect: "all" }}>{value}</b>
      <button type="button" className="mini sm" onClick={copy} aria-label={`${label} ${value} 복사`}>복사</button>
      <span className="fine" role="status" aria-live="polite">{msg}</span>
    </span>
  );
}

const catKo = (c: unknown) => SHOP_CATEGORIES[String(c) as ShopCategory]?.ko ?? String(c ?? "");
const COND_KO: Record<string, string> = { NEW: "새 상품", USED: "중고" };

type SellPhotos = Detail["sellPhotos"];

/**
 * 중고 판매 요청 (SELL_REQUEST) item fields + customer photos. Photos are returned to ADMIN only (null otherwise);
 * every thumbnail / full image request is written to the PII access log by the server.
 */
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
const won = (v: unknown) => (typeof v === "number" ? `${v.toLocaleString("ko-KR")}원` : null);

function SellDetails({ x, photos }: { x: Record<string, unknown>; photos: SellPhotos }) {
  return (
    <>
      <dt>판매 상품</dt>
      <dd>
        <b>{str(x.title) ?? "(이름 없음)"}</b>
        <div className="fine">{catKo(x.cat)} · {COND_KO[String(x.cond)] ?? String(x.cond ?? "")} · 희망가 {won(x.price) ?? "—"}</div>
      </dd>
      <dt>하자 설명</dt>
      <dd style={{ whiteSpace: "pre-wrap" }}>{str(x.defect) ?? <span className="fine">없음</span>}</dd>
      <dt>상품 설명</dt>
      <dd style={{ whiteSpace: "pre-wrap" }}>{str(x.desc) ?? <span className="fine">없음</span>}</dd>
      <dt>사진</dt>
      <dd><StaffPhotos photos={photos} alt="판매 상품 사진" /></dd>
    </>
  );
}

/**
 * 구해 주세요 (FIND_REQUEST, 帮我找): what the customer is looking for (every field, "미입력" when left empty) + photos
 * (ADMIN only, PII-logged like 我要卖 photos). The link is the customer's — opened in a new tab, never fetched.
 */
function FindDetails({ x, photos }: { x: Record<string, unknown>; photos: SellPhotos }) {
  const none = <span className="fine">미입력</span>;
  const link = str(x.link);
  return (
    <>
      <dt>분류</dt>
      <dd>{catKo(x.cat)}</dd>
      <dt>브랜드</dt>
      <dd>{str(x.brand) ?? none}</dd>
      <dt>상품명</dt>
      <dd>{str(x.title) ? <b>{str(x.title)}</b> : none}</dd>
      <dt>수량</dt>
      <dd>{typeof x.qty === "number" ? `${x.qty}개` : none}</dd>
      <dt>상품 번호·모델명</dt>
      <dd translate="no">{str(x.code) ?? none}</dd>
      <dt>최고 희망 가격</dt>
      <dd className="money">{won(x.maxPrice) ?? none}</dd>
      <dt>필요한 시기</dt>
      <dd>{str(x.neededBy) ?? none}</dd>
      <dt>받는 방법</dt>
      <dd>{typeof x.pickup === "string" && Object.hasOwn(FIND_PICKUP_KO, x.pickup) ? FIND_PICKUP_KO[x.pickup as keyof typeof FIND_PICKUP_KO] : none}</dd>
      <dt>상품 링크</dt>
      <dd>
        {link ? (
          <>
            <a href={link} target="_blank" rel="noopener noreferrer nofollow ugc" translate="no" style={{ overflowWrap: "anywhere" }}>{link}</a>
            <div className="fine">고객이 보낸 주소입니다. 새 창에서 열립니다.</div>
          </>
        ) : none}
      </dd>
      <dt>기타 설명</dt>
      <dd style={{ whiteSpace: "pre-wrap" }}>{str(x.notes) ?? none}</dd>
      <dt>사진</dt>
      <dd><StaffPhotos photos={photos} alt="찾는 상품 사진" /></dd>
    </>
  );
}

/** customer photos of 我要卖 / 帮我找 — ADMIN only (null otherwise); every image request is PII-logged by the server */
function StaffPhotos({ photos, alt }: { photos: SellPhotos; alt: string }) {
  return (
    <>
        {photos === null ? (
          <span className="fine">운영자만 볼 수 있습니다</span>
        ) : photos.length === 0 ? (
          <span className="fine">첨부 없음 (위챗으로 받을 수 있음)</span>
        ) : (
          <>
            <div className="sellph-adm">
              {photos.map((p, i) => (
                <a key={p.id} href={p.url} target="_blank" rel="noopener noreferrer" title={`사진 ${i + 1} 원본 크기로 열기 (${p.width}×${p.height})`}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- private ADMIN-only endpoint (cookie auth, no-store) */}
                  <img src={p.thumbUrl} alt={`${alt} ${i + 1}`} loading="lazy" decoding="async" />
                </a>
              ))}
            </div>
            <span className="fine">누르면 새 창에서 크게 열립니다. 비공개 사진이며 열람 기록이 남습니다.</span>
          </>
        )}
    </>
  );
}

/**
 * 상담 상세: customer data (PII access is logged by the server), status buttons (allowedTransitions), 연락함,
 * 상담 진행, staff memo; ADMIN: interpreter assignment + store attribution (reason required, locked after the contract
 * is confirmed); histories; link to the contract page.
 */
export function InquiryDetail({ id }: { id: string }) {
  const me = useMe();
  const isAdmin = me.role === "ADMIN";
  const canContract = me.permissions.includes("contract:read");
  const [d, setD] = useState<Detail | null>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusNote, setStatusNote] = useState("");
  const [memo, setMemo] = useState<string | null>(null);
  const [interps, setInterps] = useState<Opt[]>([]);
  const [interpSel, setInterpSel] = useState<string | null>(null);
  const [assignNote, setAssignNote] = useState("");
  const [allStores, setAllStores] = useState<Opt[]>([]);
  const [attrSel, setAttrSel] = useState<string | null>(null);
  const [attrReason, setAttrReason] = useState("");
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      setD(await api<Detail>(`/api/inquiries/${id}`));
      setLoadErr(null);
      setNow(clock());
    } catch (e) {
      setLoadErr(e);
    }
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
  }, [load]);

  useEffect(() => {
    if (!isAdmin) return;
    api<{ items: { id: string; name: string | null; email: string | null; status: string }[] }>("/api/admin/users?role=INTERPRETER&take=50").then(
      (r) => setInterps(r.items.filter((u) => u.status === "ACTIVE").map((u) => ({ id: u.id, label: u.name ?? u.email ?? u.id }))),
      () => {},
    );
    api<{ items: { id: string; code: string; name: string; status: string }[] }>("/api/admin/stores?take=200").then(
      (r) => setAllStores(r.items.map((s) => ({ id: s.id, label: storeLabel(s) }))),
      () => {},
    );
  }, [isAdmin]);

  /** 이 매물 계약 완료로 내리기 (계약 완료(비공개)) — after a contract was submitted; BROKER own office / ADMIN, first one wins */
  async function closeListing() {
    if (!window.confirm(CONTRACT_CLOSE_CONFIRM)) return;
    const box: { notice: string | null } = { notice: null };
    const done = await act("", async () => {
      const r = await api<{ alreadyDown: boolean; notice: string | null }>(`/api/inquiries/${id}/contract-submission/take-down`, { method: "POST", json: {} });
      box.notice = r.notice;
      return api<Detail>(`/api/inquiries/${id}`);
    });
    if (done) setOk(box.notice ?? "매물을 계약 완료(비공개)로 내렸습니다. 고객 화면에서 사라졌습니다.");
  }

  async function act(label: string, fn: () => Promise<Detail>) {
    setErr(null);
    setOk(null);
    setBusy(true);
    try {
      const nd = await fn();
      setD(nd);
      setNow(clock());
      setOk(label);
      return true;
    } catch (e) {
      setErr(e);
      if (e instanceof ApiErr && (e.code === "STATUS_CHANGED" || e.code === "INVALID_TRANSITION")) await load();
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (loadErr) {
    return (
      <>
        <ErrorBox error={loadErr instanceof ApiErr && loadErr.status === 404 ? new Error("문의를 찾을 수 없거나 볼 권한이 없습니다.") : loadErr} />
        <Link className="mini" href="/admin/inquiries">← 상담 목록</Link>
      </>
    );
  }
  if (!d) return <div className="empty" role="status">불러오는 중…</div>;

  const setStatus = (to: string) => {
    if (to === "CLOSED" && !window.confirm(me.role === "ADMIN" || me.role === "AGENCY" ? "이 문의를 종료할까요?" : "이 문의를 종료할까요?\n종료한 문의는 운영자만 다시 열 수 있습니다.")) return;
    const lbl = inqStatusKo(d, to);
    return act(`상태를 '${lbl}'${ro(lbl)} 바꿨습니다.`, () => api(`/api/inquiries/${id}`, { method: "PATCH", json: { status: to, ...(statusNote.trim() ? { note: statusNote.trim() } : {}) } })).then((r) => {
      if (r) setStatusNote("");
    });
  };
  const memoValue = memo ?? d.staffMemo;
  const interpValue = interpSel ?? d.interpreter?.id ?? "";
  const attrValue = attrSel ?? d.store?.id ?? "";
  const candidateIds = new Set((d.candidateStores ?? []).map((s) => s.id));
  /** travel inquiry handled by the product's agency (owner decision 2026-12-09) */
  const agencyTour = d.kind === "TOUR" && !!d.agency;
  const toKo = agencyTour ? TOUR_TO_KO : INQ_TO_KO;

  return (
    <>
      <p style={{ margin: "0 0 10px" }}><Link className="mini" href="/admin/inquiries">← {me.role === "AGENCY" ? "예약 문의 목록" : "상담 목록"}</Link></p>
      <div className="row" style={{ alignItems: "start", marginBottom: 10 }}>
        <div>
          <h1 style={{ fontSize: 20, margin: "0 0 6px" }}>
            {INQ_KIND_KO[d.kind] ?? d.kind} 문의 <span className={`bd ${INQ_STATUS_BD[d.status] ?? ""}`}>{inqStatusKo(d, d.status)}</span>
          </h1>
          <p className="fine" style={{ margin: "0 0 6px" }}>고객 접수 번호 <b translate="no">{inquiryRef(d.id)}</b> <span className="hint">(고객이 문의 직후 받은 번호)</span></p>
          {d.listing && (
            <div className="acts-row">
              <CopyNo no={d.listing.listingNo} />
              <Link href={`/admin/listings/${d.listing.id}`}>{d.listing.title || "(제목 없음)"}</Link>
            </div>
          )}
          {d.target && (
            <div className="acts-row">
              <span className="bd">{TARGET_TYPE_KO[d.target.type] ?? d.target.type}</span>
              {me.permissions.includes("content:read") && TARGET_ADMIN_URL[d.target.type] ? (
                <Link href={`/admin/content/${TARGET_ADMIN_URL[d.target.type]}/${d.target.id}`}>{d.target.title || "(제목 없음)"}</Link>
              ) : (
                <span>{d.target.title || "(제목 없음)"}</span>
              )}
            </div>
          )}
          <div className="fine" style={{ marginTop: 4 }}>
            접수 {fmtDateTime(d.createdAt)} · {d.member ? "회원" : "비회원"} · 고객 언어 {LANG_KO[d.lang] ?? d.lang}
            {d.office ? ` · ${d.office.name}` : ""}
            {d.agency ? ` · 담당 여행사 ${d.agency.name}` : ""}
          </div>
          <div className="badges"><ResponseNote i={d} now={now} />{d.firstResponseAt && <span className="bd pub">첫 연락 {fmtDateTime(d.firstResponseAt)}{d.firstResponseBy?.name ? ` · ${d.firstResponseBy.name}` : ""}</span>}</div>
        </div>
      </div>

      {ok && <p className="msg-ok" role="status">{ok}</p>}
      <ErrorBox error={err} />

      <div className="side">
        <section className="asec" aria-labelledby="s-cust">
          <h2 id="s-cust">고객 정보</h2>
          <p className="fine" style={{ marginTop: 0 }}>개인정보입니다. 이 화면을 열 때마다 열람 기록이 남습니다. 상담 외 목적으로 쓰지 마세요.</p>
          {agencyTour && (
            <p className="fine" style={{ marginTop: 0 }}>
              고객은 담당 여행사({d.agency!.name})에 연락처를 제공하는 데 동의했습니다. {me.role === "AGENCY" ? "위챗 또는 전화로 직접 연락해 일정·요금을 안내하고 대금을 받으세요." : "여행사가 직접 연락·수납하고 예약 실적을 입력합니다."}
            </p>
          )}
          <dl className="kv">
            <dt>위챗 ID</dt>
            <dd>
              {!d.wechatId ? (
                <span className="fine">미입력{d.kind === "FIND_REQUEST" ? " (전화번호로 연락)" : ""}</span>
              ) : d.contactMasked ? (
                <>
                  <b translate="no">{d.wechatId}</b>
                  <div className="fine">일부를 가려서 표시합니다. 고객 연락은 플랫폼 상담원이 합니다.</div>
                </>
              ) : (
                <CopyText value={d.wechatId} label="위챗 ID" />
              )}
            </dd>
            <dt>{d.kind === "PARTNERSHIP" ? "업체명·이름" : "이름"}</dt>
            <dd>{d.name || <span className="fine">미입력</span>}</dd>
            <dt>연락처</dt>
            <dd>{!d.phone ? <span className="fine">미입력</span> : d.contactMasked ? <span translate="no">{d.phone}</span> : <a href={`tel:${d.phone}`}>{d.phone}</a>}</dd>
            {(d.kind === "PARTNERSHIP" || d.email) && (
              <>
                <dt>이메일</dt>
                <dd>{d.email ? <a href={`mailto:${d.email}`} translate="no">{d.email}</a> : <span className="fine">미입력</span>}</dd>
              </>
            )}
            {d.kind === "TOUR" ? (
              <>
                <dt>여행 날짜</dt>
                <dd>{d.moveIn ?? (typeof d.details?.date === "string" ? d.details.date : "—")}</dd>
              </>
            ) : d.kind === "RENT" || d.kind === "ESTATE" ? (
              <>
                <dt>입주 희망일</dt>
                <dd>{d.moveIn ? `${d.moveIn}${d.moveOut ? ` ~ ${d.moveOut}` : ""}` : "—"}</dd>
                <dt>체류 기간</dt>
                <dd>{stayKo(d) || "—"}</dd>
              </>
            ) : null}
            {d.kind !== "FIND_REQUEST" && d.kind !== "SELL_REQUEST" && d.kind !== "PARTNERSHIP" && (
              <>
                <dt>인원</dt>
                <dd>{d.people ? `${d.people}명` : "—"} {d.overPeople && <span className="bd miss">권장 인원 초과 · 추가 요금 안내 확인함</span>}</dd>
              </>
            )}
            {d.kind === "SELL_REQUEST" && d.details && <SellDetails x={d.details} photos={d.sellPhotos} />}
            {d.kind === "FIND_REQUEST" && d.details && <FindDetails x={d.details} photos={d.sellPhotos} />}
            {d.kind === "PARTNERSHIP" && (
              <>
                <dt>제휴 부문</dt>
                <dd><b>{PARTNER_SECTORS[String(d.details?.sector) as PartnerSector]?.ko ?? String(d.details?.sector ?? "—")}</b></dd>
                <dt>사진</dt>
                <dd><StaffPhotos photos={d.sellPhotos} alt="제휴 문의 첨부 사진" /></dd>
              </>
            )}
            {d.kind === "LAND_REPORT" && (
              <>
                <dt>요청</dt>
                <dd>개발가능성 법규 검토서·투자가치 의견서 (유료) — 비용·기간을 위챗으로 안내한 뒤 진행</dd>
              </>
            )}
            <dt>{d.kind === "PARTNERSHIP" ? "문의사항" : "남긴 말"}</dt>
            <dd style={{ whiteSpace: "pre-wrap" }}>{d.message || <span className="fine">없음</span>}</dd>
            <dt>개인정보 동의</dt>
            <dd className="fine">
              {fmtDateTime(d.consentAt)} · 버전 {d.consentVersion}
              {isConsentTextId(d.consentText) ? ` · 문구: ${CONSENT_TEXT_KO[d.consentText]}` : ""}
            </dd>
          </dl>
        </section>

        <section className="asec" aria-labelledby="s-act">
          <h2 id="s-act">처리</h2>
          {!d.firstResponseAt && d.canMarkContacted && (
            <button className="mini acc" style={{ width: "100%", marginBottom: 10 }} disabled={busy} onClick={() => act("연락함으로 기록했습니다.", () => api(`/api/inquiries/${id}/contacted`, { method: "POST" }))}>
              연락함 ({d.kind === "PARTNERSHIP" ? "고객에게" : d.wechatId ? "위챗으로" : "전화로"} 첫 연락을 했어요)
            </button>
          )}
          {!d.firstResponseAt && !d.canMarkContacted && (
            <p className="warn" style={{ margin: "0 0 10px" }}>
              고객 첫 연락은 플랫폼 상담원(梦想15分钟 공식 위챗)이 합니다. 고객에게 먼저 연락하지 마세요. 플랫폼 상담원이 연락한 뒤 상담 진행을 표시할 수 있습니다.
            </p>
          )}
          <label className="chkrow">
            <input
              type="checkbox"
              checked={!!d.consultedAt}
              disabled={busy || (!d.firstResponseAt && !d.canMarkContacted)}
              onChange={(e) => act(e.target.checked ? "상담 진행으로 표시했습니다." : "상담 진행 표시를 풀었습니다.", () => api(`/api/inquiries/${id}`, { method: "PATCH", json: { consulted: e.target.checked } }))}
            />
            <span>
              상담 진행 {d.consultedAt && <span className="fine">· {fmtDateTime(d.consultedAt)}{d.consultedBy?.name ? ` · ${d.consultedBy.name}` : ""}</span>}
            </span>
          </label>
          <h3>상태 바꾸기</h3>
          {d.allowedTransitions.length ? (
            <>
              <div className="acts-row">
                {d.allowedTransitions.map((to) => (
                  <button key={to} className={`mini ${to === "CLOSED" ? "" : "pri"}`} disabled={busy} onClick={() => setStatus(to)}>
                    {d.status === "CLOSED" ? `다시 열기 · ${inqStatusKo(d, to)}` : toKo[to] ?? to}
                  </button>
                ))}
              </div>
              <label style={{ marginTop: 8 }}>
                상태 변경 메모 (선택, 이력에 남음)
                <input value={statusNote} onChange={(e) => setStatusNote(e.target.value)} maxLength={500} />
              </label>
              {me.role === "BROKER" && d.contractSubmission?.status === "SUBMITTED" && d.status !== "CLOSED" && (
                <p className="fine">계약서를 제출해 운영자 확인을 기다리는 중이라 종료할 수 없습니다.</p>
              )}
              {!isAdmin && !agencyTour && <p className="fine">&lsquo;계약&rsquo; 상태는 계약 내용을 입력하고 운영자가 확인하면 자동으로 바뀝니다.</p>}
              {agencyTour && <p className="fine">&lsquo;예약 확정&rsquo;은 아래에서 예약 실적을 입력하면 자동으로 바뀝니다.</p>}
            </>
          ) : me.role === "BROKER" && d.contractSubmission?.status === "SUBMITTED" && d.status !== "CLOSED" ? (
            <p className="fine">계약서를 제출해 운영자 확인을 기다리는 중이라 지금은 상태를 바꿀 수 없습니다.</p>
          ) : (
            <p className="fine">이 계정이 바꿀 수 있는 상태가 없습니다.</p>
          )}
          <h3>직원 메모</h3>
          <label>
            <span className="sr-only">직원 메모</span>
            <textarea rows={4} maxLength={4000} value={memoValue} onChange={(e) => setMemo(e.target.value)} placeholder="고객과 나눈 내용, 다음 연락 예정 등 (고객에게 보이지 않음)" />
          </label>
          <button
            className="mini pri"
            style={{ marginTop: 6 }}
            disabled={busy || memo === null || memo === d.staffMemo}
            onClick={() => act("메모를 저장했습니다.", () => api(`/api/inquiries/${id}`, { method: "PATCH", json: { staffMemo: memoValue } })).then((r) => r && setMemo(null))}
          >
            메모 저장
          </button>
          {canContract && (
            <>
              <h3>계약</h3>
              <div className="acts-row">
                {d.contractSubmission ? (
                  <span className={`bd ${CONTRACT_SUB_BD[d.contractSubmission.status] ?? ""}`}>
                    {CONTRACT_SUB_KO[d.contractSubmission.status] ?? d.contractSubmission.status}
                    {d.contractSubmission.payable ? " · 지급 대상" : ""}
                  </span>
                ) : (
                  <span className="fine">계약 내용 미입력</span>
                )}
                <Link className="mini" href={`/admin/inquiries/${id}/contract`}>계약 내용 {d.contractSubmission ? "보기" : "입력"} →</Link>
              </div>
              {d.listing && d.contractSubmission && d.contractSubmission.status !== "REJECTED" && (me.role === "BROKER" || isAdmin) && (
                <div className="acts-row" style={{ marginTop: 6 }}>
                  {d.listing.status === "approved" ? (
                    <button className="mini" disabled={busy} onClick={closeListing}>이 매물 계약 완료로 내리기</button>
                  ) : d.listing.status === "contracted" ? (
                    <span className="bd contracted">매물: 계약 완료(비공개)</span>
                  ) : null}
                </div>
              )}
            </>
          )}
          {agencyTour && (
            <TravelBookingPanel
              inquiryId={id}
              booking={d.booking}
              canRecord={me.permissions.includes("travel_booking:record")}
              closed={d.status === "CLOSED"}
              defaults={{ serviceDate: d.moveIn ?? (typeof d.details?.date === "string" ? d.details.date : ""), people: d.people }}
              onCreated={load}
            />
          )}
          {isAdmin && agencyTour && <p className="fine">여행사 상품은 플랫폼 주문을 만들지 않습니다. 여행사가 대금을 직접 받고 예약 실적을 입력합니다 (수수료: 여행사 실적·수수료).</p>}
          {isAdmin && (d.kind === "SHOP" || (d.kind === "TOUR" && !agencyTour)) && (
            <>
              <h3>주문 (쇼핑·여행)</h3>
              <div className="acts-row">
                <Link className="mini pri" href={`/admin/orders/new?inquiryId=${id}`}>주문 만들기</Link>
                <Link className="mini" href={`/admin/orders?inquiryId=${id}`}>이 문의의 주문 보기</Link>
              </div>
            </>
          )}
        </section>
      </div>

      {isAdmin && (
        <div className="side">
          {d.kind === "FIND_REQUEST" || d.kind === "PARTNERSHIP" ? (
            <section className="asec" aria-labelledby="s-int">
              <h2 id="s-int">통역원 배정</h2>
              <p className="fine" style={{ marginTop: 0 }}>이 문의는 운영자만 처리합니다. 통역원에게 배정할 수 없습니다.</p>
            </section>
          ) : d.agency ? (
            <section className="asec" aria-labelledby="s-int">
              <h2 id="s-int">통역원 배정</h2>
              <p className="fine" style={{ marginTop: 0 }}>여행사({d.agency.name})가 직접 응대하는 여행 상품 문의입니다. 통역원에게 배정할 수 없습니다.</p>
              {d.interpreter && (
                <>
                  <p className="fine">예전에 배정된 통역원: {d.interpreter.name || d.interpreter.id} (이 통역원에게는 보이지 않습니다)</p>
                  <button
                    className="mini"
                    disabled={busy}
                    onClick={() => act("배정을 해제했습니다.", () => api(`/api/inquiries/${id}/assign`, { method: "POST", json: { interpreterId: null } }))}
                  >
                    배정 해제
                  </button>
                </>
              )}
            </section>
          ) : (
            <section className="asec" aria-labelledby="s-int">
              <h2 id="s-int">통역원 배정</h2>
              <p className="fine" style={{ marginTop: 0 }}>배정된 통역원만 이 문의를 볼 수 있고, 배정하면 알림이 갑니다.</p>
              <label>
                통역원
                <select value={interpValue} onChange={(e) => setInterpSel(e.target.value)} disabled={busy}>
                  <option value="">미배정</option>
                  {d.interpreter && !interps.some((u) => u.id === d.interpreter!.id) && <option value={d.interpreter.id}>{d.interpreter.name || d.interpreter.id}</option>}
                  {interps.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
                </select>
              </label>
              <label style={{ marginTop: 6 }}>
                메모 (선택)
                <input value={assignNote} onChange={(e) => setAssignNote(e.target.value)} maxLength={500} />
              </label>
              <button
                className="mini pri"
                style={{ marginTop: 6 }}
                disabled={busy || interpValue === (d.interpreter?.id ?? "")}
                onClick={() =>
                  act(interpValue ? "통역원을 배정했습니다." : "배정을 해제했습니다.", () =>
                    api(`/api/inquiries/${id}/assign`, { method: "POST", json: { interpreterId: interpValue || null, ...(assignNote.trim() ? { note: assignNote.trim() } : {}) } }),
                  ).then((r) => {
                    if (r) {
                      setInterpSel(null);
                      setAssignNote("");
                    }
                  })
                }
              >
                {interpValue ? "배정 저장" : "배정 해제"}
              </button>
              {d.assignmentHistory && d.assignmentHistory.length > 0 && (
                <>
                  <h3>배정 이력</h3>
                  <ol className="hist">
                    {d.assignmentHistory.map((a, k) => (
                      <li key={k}>
                        <span className="fine">{fmtDateTime(a.at)}</span> {a.from?.name || "미배정"} → <b>{a.to?.name || "미배정"}</b> <span className="fine">· {a.by.name}{a.note ? ` · ${a.note}` : ""}</span>
                      </li>
                    ))}
                  </ol>
                </>
              )}
            </section>
          )}

          <section className="asec" aria-labelledby="s-attr">
            <h2 id="s-attr">귀속 매장 (QR)</h2>
            <dl className="kv">
              <dt>현재</dt>
              <dd><b>{storeLabel(d.store)}</b></dd>
              <dt>정한 방법</dt>
              <dd>{d.attributionMethod ? ATTR_METHOD_KO[d.attributionMethod] ?? d.attributionMethod : "—"}</dd>
              <dt>스캔 후보</dt>
              <dd>{d.candidateStores?.length ? d.candidateStores.map((s) => storeLabel(s)).join(", ") : "없음"}</dd>
            </dl>
            {d.attributionLocked ? (
              <p className="msg-ok" style={{ marginTop: 10 }}>계약이 확인되어 귀속 매장(지급 대상)이 고정되었습니다. 바꿀 수 없습니다.</p>
            ) : (
              <>
                <h3>예외 변경 (운영자)</h3>
                <p className="fine" style={{ marginTop: 0 }}>고객이 고른 매장은 정산 근거입니다. 예외일 때만 바꾸고 사유를 남기세요.</p>
                <label>
                  바꿀 매장
                  <select value={attrValue} onChange={(e) => setAttrSel(e.target.value)} disabled={busy}>
                    <option value="">귀속 없음</option>
                    {(d.candidateStores ?? []).length > 0 && (
                      <optgroup label="고객이 스캔한 매장">
                        {(d.candidateStores ?? []).map((s) => <option key={s.id} value={s.id}>{storeLabel(s)}</option>)}
                      </optgroup>
                    )}
                    <optgroup label="그 밖의 매장">
                      {allStores.filter((s) => !candidateIds.has(s.id)).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                    </optgroup>
                  </select>
                </label>
                <label style={{ marginTop: 6 }}>
                  변경 사유 (필수)
                  <input value={attrReason} onChange={(e) => setAttrReason(e.target.value)} maxLength={500} placeholder="예: 고객이 위챗으로 다른 매장을 통해 왔다고 정정" />
                </label>
                <button
                  className="mini pri"
                  style={{ marginTop: 6 }}
                  disabled={busy || attrValue === (d.store?.id ?? "") || attrReason.trim().length < 2}
                  onClick={() =>
                    act("귀속 매장을 바꿨습니다.", () => api(`/api/inquiries/${id}/attribution`, { method: "POST", json: { storeId: attrValue || null, reason: attrReason.trim() } })).then((r) => {
                      if (r) {
                        setAttrSel(null);
                        setAttrReason("");
                      }
                    })
                  }
                >
                  귀속 매장 변경
                </button>
              </>
            )}
            {d.attributionHistory && d.attributionHistory.length > 0 && (
              <>
                <h3>귀속 이력</h3>
                <ol className="hist">
                  {d.attributionHistory.map((a, k) => (
                    <li key={k}>
                      <span className="fine">{fmtDateTime(a.at)}</span> {a.from ? storeLabel(a.from) : "—"} → <b>{storeLabel(a.to)}</b>{" "}
                      <span className="fine">· {ATTR_METHOD_KO[a.method] ?? a.method} · {a.by?.name ?? "시스템"} · {a.reason}</span>
                    </li>
                  ))}
                </ol>
              </>
            )}
          </section>
        </div>
      )}

      <section className="asec" aria-labelledby="s-hist">
        <h2 id="s-hist">상태 이력</h2>
        <ol className="hist">
          {d.statusHistory.map((h, k) => (
            <li key={k}>
              <span className="fine">{fmtDateTime(h.at)}</span> {h.from ? inqStatusKo(d, h.from) : "접수"} → <b>{inqStatusKo(d, h.to)}</b>{" "}
              <span className="fine">· {h.by?.name ?? "고객"}{h.note ? ` · ${h.note}` : ""}</span>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
