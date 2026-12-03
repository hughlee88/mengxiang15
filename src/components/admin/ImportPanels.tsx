"use client";

import { withRo } from "@/lib/josa";
import { useState } from "react";
import Link from "next/link";
import { MEDIA_CATEGORIES, type MediaCategory } from "@/lib/listing-fields";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { LANG_KO, REVIEW_KO, STATUS_KO, fieldLabel, fmtDateTime } from "./labels";
import type { PropertySuggestions, StaffListing } from "./ListingEditor";
import { useFlash } from "./flash";

type Scope = "unit" | "building";
type Suggestion = PropertySuggestions["sameUnit"][number] & { propertyId?: string; propertyNo?: string; unit?: { dong: string | null; ho: string | null } };

export interface ImportParts {
  media: boolean;
  legalFixed: boolean;
  legalExtra: ("floor" | "direction")[];
  interiorMedia: boolean;
  terms: boolean;
  text: boolean;
  translations: boolean;
}

/** POST /api/listings/:id/import-from → report (src/server/listings/import.ts) */
export interface ImportReport {
  scope: Scope;
  sourceListingId: string;
  sourceListingNo: string;
  legal?: { copied: string[]; est: string[]; needsBrokerConfirmation: boolean };
  terms?: { copied: string[] };
  text?: { copied: boolean };
  media?: { copied: { id: string; sourceMediaId: string; category: string; flag: string | null }[]; skipped: { id: string; category: string; reason: string }[]; siblingPending: number };
  translations?: { lang: "zh-CN" | "en"; sourceStatus: string; reviewStatus: string; kept: boolean; textChanged: boolean; staleFields: string[]; missingFields: string[] }[];
  parts: ImportParts;
}

export const SCOPE_KO: Record<Scope, string> = { unit: "같은 호실", building: "같은 건물 다른 호실" };

const PART_KO: Record<"media" | "legalFixed" | "terms" | "text" | "translations", string> = {
  media: "사진·영상",
  legalFixed: "고정 법정 항목",
  terms: "임대 조건",
  text: "소개글(한국어)",
  translations: "번역(중국어·영어)",
};
const PART_HINT: Record<keyof typeof PART_KO, string> = {
  media: "파일을 다시 올리지 않고 같은 파일을 함께 씁니다",
  legalFixed: "면적·층수·사용승인일·주차 등. 보증금·월세·관리비·입주 가능일은 불러오지 않습니다",
  terms: "최소 계약 기간·권장 인원·추가 인원·위약금",
  text: "제목·소개문·태그",
  translations: "통역원이 검수한 번역. 한국어가 같은 항목만 그대로 유지됩니다",
};

const SKIP_KO: Record<string, string> = {
  NOT_READY: "처리(변환)가 끝나지 않은 파일",
  FLAGGED: "확인이 필요한 표시(자르기 대기·처리 실패·다른 호실 자료 등)가 있는 파일",
  CATEGORY_NOT_ALLOWED: "이 매물 유형에는 없는 분류",
  NOT_IN_SCOPE: "다른 호실의 실내 사진·영상 (선택하지 않음)",
  DEFECTS_OTHER_UNIT: "다른 호실의 하자 사진은 불러오지 않음",
  CATEGORY_FULL: "분류별 최대 개수를 넘음",
  WRONG_KIND: "분류와 파일 종류(사진/영상)가 맞지 않음",
  DELETED: "원본 매물에서 삭제됨",
};

/** "addr" → 소재지, "est.nearby" → 주변 시설 … */
export function trFieldLabel(k: string) {
  return k.includes(".") ? fieldLabel(k) : fieldLabel(`legal.${k}`);
}
const catKo = (c: string) => MEDIA_CATEGORIES[c as MediaCategory]?.ko ?? c;

function defaultParts(scope: Scope): ImportParts {
  return scope === "unit"
    ? { media: true, legalFixed: true, legalExtra: [], interiorMedia: false, terms: true, text: true, translations: true }
    : { media: true, legalFixed: true, legalExtra: [], interiorMedia: false, terms: true, text: false, translations: false };
}

function SuggestionCard({ s, scope, selected, onSelect }: { s: Suggestion; scope: Scope; selected: boolean; onSelect: () => void }) {
  const unitLabel = s.unit ? [s.unit.dong ? `${s.unit.dong}동` : "", s.unit.ho ? `${s.unit.ho}호` : ""].filter(Boolean).join(" ") : "";
  return (
    <li className="upcard" style={{ marginTop: 0, gridTemplateColumns: "72px minmax(0,1fr) auto", alignItems: "center", ...(selected ? { boxShadow: "inset 0 0 0 2px var(--brand)" } : {}) }}>
      {s.coverThumbUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- own /api/media
        <img className="rthumb" style={{ width: 72, height: 72 }} src={s.coverThumbUrl} alt={`${s.listingNo} 대표 사진`} loading="lazy" />
      ) : (
        <span className="rthumb" style={{ width: 72, height: 72 }} aria-hidden="true">사진 없음</span>
      )}
      <div>
        <div>
          {s.isMaster && <b title="호실 대표 자료 (가장 최근에 공개된 매물)" style={{ color: "var(--accent)" }}>★ </b>}
          <span className="lnocol" translate="no">{s.listingNo}</span>
          {unitLabel && <b> · {unitLabel}</b>}
          {s.propertyNo && <span className="fine"> ({s.propertyNo})</span>}
        </div>
        <div className="fine">{s.officeName}{s.ownOffice ? " (우리 사무소)" : ""}</div>
        <div className="badges">
          {s.isMaster && <span className="bd approved">★ 호실 대표 자료</span>}
          <span className={`bd ${s.status}`}>{STATUS_KO[s.status] ?? s.status}</span>
          {s.approvedAt && <span className="bd">공개 {fmtDateTime(s.approvedAt)}</span>}
          <span className="bd">사진·영상 {s.mediaCount}개</span>
          <span className={`bd ${s.hasPublishedZh ? "pub" : ""}`}>{s.hasPublishedZh ? "중국어 번역 있음" : "중국어 번역 없음"}</span>
        </div>
      </div>
      <button className={`mini ${selected ? "pri" : ""}`} aria-pressed={selected} onClick={onSelect} aria-label={`${s.listingNo} ${scope === "unit" ? "같은 호실" : "같은 건물"} 매물에서 불러오기`}>
        {selected ? "선택됨" : "선택"}
      </button>
    </li>
  );
}

/**
 * 이전 자료 불러오기: earlier listings of the same unit (master ★ first) and of other units in the same building.
 * Only for draft listings. The import report is kept by the caller (survives the editor remount).
 */
export function ImportPanel({ l, onChange, onReport }: { l: StaffListing; onChange: (l: StaffListing) => void; onReport: (r: ImportReport) => void }) {
  const sug = l.propertySuggestions;
  const sameUnit = (sug?.sameUnit ?? []) as Suggestion[];
  const sameBuilding = (sug?.sameBuilding ?? []) as Suggestion[];
  const [sel, setSel] = useState<{ id: string; scope: Scope } | null>(null);
  const [parts, setParts] = useState<ImportParts>(defaultParts("unit"));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  if (l.status !== "draft" || (!sameUnit.length && !sameBuilding.length)) return null;
  const chosen = sel ? [...sameUnit, ...sameBuilding].find((x) => x.listingId === sel.id) ?? null : null;

  function choose(s: Suggestion, scope: Scope) {
    setSel({ id: s.listingId, scope });
    setParts(defaultParts(scope));
    setErr(null);
  }

  async function run() {
    if (!sel || !chosen) return;
    const any = parts.media || parts.legalFixed || parts.terms || parts.text || parts.translations;
    if (!any) {
      setErr(new Error("불러올 항목을 하나 이상 고르세요."));
      return;
    }
    if (!window.confirm(`${chosen.listingNo}에서 고른 자료를 불러올까요? 이미 입력한 같은 항목은 불러온 값으로 바뀝니다.`)) return;
    setBusy(true);
    setErr(null);
    try {
      const body = { sourceListingId: sel.id, parts: sel.scope === "unit" ? { ...parts, legalExtra: [], interiorMedia: false } : parts };
      const r = await api<{ report: ImportReport; listing: StaffListing }>(`/api/listings/${l.id}/import-from`, { method: "POST", json: body });
      onReport(r.report);
      onChange(r.listing);
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  }

  const toggle = (k: keyof typeof PART_KO) => setParts((p) => ({ ...p, [k]: !p[k] }));
  const toggleExtra = (k: "floor" | "direction") => setParts((p) => ({ ...p, legalExtra: p.legalExtra.includes(k) ? p.legalExtra.filter((x) => x !== k) : [...p.legalExtra, k] }));

  const buildingList = (
    <ul className="rawlist" aria-label="같은 건물 다른 호실의 이전 매물">
      {sameBuilding.map((s) => <SuggestionCard key={s.listingId} s={s} scope="building" selected={sel?.id === s.listingId} onSelect={() => choose(s, "building")} />)}
    </ul>
  );

  return (
    <section className="asec" aria-labelledby="s-imp" style={{ borderColor: "var(--brand)" }}>
      <h2 id="s-imp">이전 자료 불러오기</h2>
      <p className="fine" style={{ marginTop: 0 }}>
        이 호실(또는 같은 건물)에 예전에 올린 매물이 있습니다. 사진·영상과 바뀌지 않는 법정 항목을 다시 입력하지 않고 불러올 수 있습니다.
        불러온 매물은 플랫폼 운영자가 검토를 마친 뒤에 공개되며, 불러온 법정 표시 항목은 공인중개사가 직접 확인해야 승인 요청을 할 수 있습니다.
      </p>
      {l.importInfo && <p className="fine">이미 {l.importInfo.sourceListingNo ?? ""}에서 불러왔습니다 ({fmtDateTime(l.importInfo.importedAt)}). 다시 불러오면 고른 항목을 덮어씁니다.</p>}

      <h3>같은 호실의 이전 매물 ({sameUnit.length})</h3>
      {sameUnit.length ? (
        <ul className="rawlist" aria-label="같은 호실의 이전 매물">
          {sameUnit.map((s) => <SuggestionCard key={s.listingId} s={s} scope="unit" selected={sel?.id === s.listingId} onSelect={() => choose(s, "unit")} />)}
        </ul>
      ) : (
        <p className="fine">이 호실의 이전 매물이 없습니다.</p>
      )}

      {sameBuilding.length > 0 &&
        (sameUnit.length ? (
          <details style={{ marginTop: 10 }} open={sel?.scope === "building" || undefined}>
            <summary className="mini" style={{ display: "inline-grid", cursor: "pointer" }}>같은 건물 다른 호실 ({sameBuilding.length}) 보기</summary>
            {buildingList}
          </details>
        ) : (
          <>
            <h3>같은 건물 다른 호실 ({sameBuilding.length})</h3>
            {buildingList}
          </>
        ))}

      {chosen && sel && (
        <fieldset className="slot" style={{ marginTop: 12 }}>
          <legend style={{ fontWeight: 700, padding: "0 6px" }}>
            {chosen.listingNo}에서 불러올 항목 · {SCOPE_KO[sel.scope]}
          </legend>
          <div style={{ display: "grid", gap: 2 }}>
            {(Object.keys(PART_KO) as (keyof typeof PART_KO)[]).map((k) => (
              <label key={k} className="chk">
                <input type="checkbox" checked={parts[k]} onChange={() => toggle(k)} />
                <span>
                  <b>{PART_KO[k]}</b> <span className="fine">· {PART_HINT[k]}</span>
                </span>
              </label>
            ))}
            {sel.scope === "building" && (
              <>
                <div className="chk" role="group" aria-labelledby="imp-extra-l" style={{ cursor: "default" }}>
                  <span aria-hidden="true" />
                  <span>
                    <b id="imp-extra-l">해당 층·방향 포함</b> <span className="fine">· 기본으로는 소재지·해당 층·방향을 불러오지 않습니다. 같은 라인(위·아래층)이라 값이 같을 때만 고르세요</span>
                    <span className="acts-row">
                      {(["floor", "direction"] as const).map((k) => (
                        <label key={k} className="chkrow" style={{ fontSize: 14 }}>
                          <input type="checkbox" checked={parts.legalExtra.includes(k)} disabled={!parts.legalFixed} onChange={() => toggleExtra(k)} /> {fieldLabel(`legal.${k}`)} 포함
                        </label>
                      ))}
                    </span>
                  </span>
                </div>
                <label className="chk">
                  <input type="checkbox" checked={parts.interiorMedia} disabled={!parts.media} onChange={() => setParts((p) => ({ ...p, interiorMedia: !p.interiorMedia }))} />
                  <span>
                    <b>실내 사진·영상 포함</b> <span className="fine">· 기본으로는 건물 외관·현관·위치도만 불러옵니다</span>
                  </span>
                </label>
                {parts.interiorMedia && parts.media && (
                  <div className="missing" role="alert">
                    <b>다른 호실의 실내 사진은 운영자 확인 후에만 공개됩니다. 실제 구조가 같을 때만 선택하세요.</b>
                  </div>
                )}
              </>
            )}
          </div>
          <p className="fine">
            {sel.scope === "building"
              ? "하자 사진은 다른 호실에서 절대 불러오지 않습니다. 이 호실의 하자는 직접 촬영해 올려 주세요."
              : "하자 사진도 같은 호실의 기록이라 함께 불러옵니다. 이미 고친 하자는 운영자에게 삭제를 요청하세요."}
            {" "}보증금·월세·관리비·입주 가능일은 매번 다르므로 불러오지 않습니다.
          </p>
          <div className="acts-row">
            <button className="mini pri" onClick={run} disabled={busy}>{busy ? "불러오는 중…" : "고른 항목 불러오기"}</button>
            <button className="mini" onClick={() => setSel(null)} disabled={busy}>취소</button>
          </div>
          <ErrorBox error={err} />
        </fieldset>
      )}
    </section>
  );
}

/** Result of the last import (copied / skipped with reasons, translations kept or needing re-review). */
export function ImportReportView({ r, onClose }: { r: ImportReport; onClose: () => void }) {
  const copiedByCat = new Map<string, number>();
  for (const c of r.media?.copied ?? []) copiedByCat.set(c.category, (copiedByCat.get(c.category) ?? 0) + 1);
  const skippedByReason = new Map<string, string[]>();
  for (const s of r.media?.skipped ?? []) skippedByReason.set(s.reason, [...(skippedByReason.get(s.reason) ?? []), catKo(s.category)]);
  return (
    <section className="newmsg" role="status" aria-labelledby="s-imprep" style={{ color: "var(--ink)", background: "var(--card)", border: "1px solid var(--brand)" }}>
      <div className="row">
        <b id="s-imprep">불러오기 결과 · {r.sourceListingNo} ({SCOPE_KO[r.scope]})</b>
        <button className="mini" onClick={onClose}>닫기</button>
      </div>
      <ul style={{ margin: 0, paddingLeft: 20, display: "grid", gap: 4 }}>
        {r.legal && (
          <li>
            <b>법정 항목 {r.legal.copied.length + r.legal.est.length}개</b>: {[...r.legal.copied.map((k) => fieldLabel(`legal.${k}`)), ...r.legal.est.map((k) => fieldLabel(`est.${k}`))].join(", ") || "없음"}
            <div className="fine">
              보증금·월세·관리비·입주 가능일{r.scope === "building" ? `, 소재지${r.parts.legalExtra.includes("floor") ? "" : "·해당 층"}${r.parts.legalExtra.includes("direction") ? "" : "·방향"}` : ""}은 불러오지 않았습니다 — 직접 입력하세요. 불러온 법정 항목은 공인중개사가 확인해야 합니다.
            </div>
          </li>
        )}
        {r.terms && <li><b>임대 조건</b>: {r.terms.copied.map((k) => fieldLabel(`terms.${k}`)).join(", ")}</li>}
        {r.text && <li><b>소개글(한국어)</b>: 제목·소개문·태그를 불러왔습니다.</li>}
        {r.media && (
          <li>
            <b>사진·영상 {r.media.copied.length}개 불러옴</b>
            {copiedByCat.size > 0 && <>: {[...copiedByCat].map(([c, n]) => `${catKo(c)} ${n}`).join(", ")}</>}
            {r.media.siblingPending > 0 && <div className="fine" style={{ color: "var(--errInk)" }}>다른 호실의 실내 사진·영상 {r.media.siblingPending}개는 운영자가 확인하기 전까지 고객 화면에 나오지 않습니다.</div>}
            {skippedByReason.size > 0 && (
              <div>
                불러오지 않음 {r.media.skipped.length}개:
                <ul style={{ margin: "2px 0 0", paddingLeft: 18 }}>
                  {[...skippedByReason].map(([reason, cats]) => (
                    <li key={reason}>{SKIP_KO[reason] ?? reason} — {cats.join(", ")} ({cats.length})</li>
                  ))}
                </ul>
              </div>
            )}
          </li>
        )}
        {r.translations && (
          <li>
            <b>번역</b>
            {r.translations.length === 0 && ": 원본 매물에 번역이 없습니다."}
            <ul style={{ margin: "2px 0 0", paddingLeft: 18 }}>
              {r.translations.map((t) => (
                <li key={t.lang}>
                  {LANG_KO[t.lang]}: {t.kept ? `그대로 유지 (${REVIEW_KO[t.reviewStatus] ?? t.reviewStatus})` : `다시 검수 필요 (${withRo(REVIEW_KO[t.reviewStatus] ?? t.reviewStatus)} 바뀜)`}
                  {t.textChanged && " · 한국어 소개글이 달라 번역 초안으로 돌렸습니다"}
                  {t.staleFields.length > 0 && ` · 한국어 값이 달라 다시 번역할 항목: ${t.staleFields.map(trFieldLabel).join(", ")}`}
                  {t.missingFields.length > 0 && ` · 번역이 없는 항목: ${t.missingFields.map(trFieldLabel).join(", ")}`}
                </li>
              ))}
            </ul>
          </li>
        )}
      </ul>
      <span className="fine">불러온 자료는 플랫폼 운영자가 검토를 마쳐야 승인(공개)할 수 있습니다.</span>
    </section>
  );
}

/** Broker: confirm imported (or ADMIN-edited) legal particulars — legally responsible. Others: read-only notice. */
export function LegalConfirmBanner({ l, role, onChange }: { l: StaffListing; role: string; onChange: (l: StaffListing) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [, setOk] = useFlash("status");
  if (!l.legalConfirmation.required) return null;
  async function confirm() {
    setBusy(true);
    setErr(null);
    try {
      const next = await api<StaffListing>(`/api/listings/${l.id}/confirm-legal`, { method: "POST" });
      setOk("법정 표시 항목 확인을 기록했습니다.");
      onChange(next);
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  }
  const byAdmin = l.importInfo?.importedAt && l.legalConfirmation.importedAt && l.legalConfirmation.importedAt > l.importInfo.importedAt;
  return (
    <section className="missing" role="region" aria-labelledby="s-legconf" style={{ background: "var(--warn)", color: "var(--warnInk)", marginBottom: 14 }}>
      <b id="s-legconf" style={{ fontSize: 16 }}>불러온 법정 표시 항목을 확인해 주세요</b>
      <p style={{ margin: "6px 0" }}>
        {byAdmin ? "플랫폼 운영자가 검토 중에 법정 표시 항목을 고쳤습니다. " : "이전 매물에서 불러온 법정 표시 항목이 있습니다. "}
        아래 &lsquo;법정 표시사항&rsquo;이 실제와 같은지 확인하세요. 표시 내용의 법적 책임은 공인중개사에게 있습니다.
        {l.legalConfirmation.importedAt && <span className="fine"> ({fmtDateTime(l.legalConfirmation.importedAt)} 변경)</span>}
      </p>
      {role === "BROKER" ? (
        <div className="acts-row">
          <button className="mini acc" onClick={confirm} disabled={busy}>{busy ? "기록 중…" : "법정 항목 확인 완료"}</button>
          <span className="fine">확인 전에는 승인 요청(제출)과 승인을 할 수 없습니다. 법정 항목을 고쳐 저장해도 확인한 것으로 기록됩니다.</span>
        </div>
      ) : (
        <span className="fine">공인중개사의 확인을 기다리는 중입니다. 확인 전에는 승인할 수 없습니다.</span>
      )}
      <ErrorBox error={err} />
    </section>
  );
}

const IMPORT_PART_KEYS = ["media", "legalFixed", "terms", "text", "translations"] as const;

/** Parts list of importInfo.importedParts in Korean */
function partsKo(p: Record<string, unknown> | null) {
  if (!p) return "—";
  const out: string[] = IMPORT_PART_KEYS.filter((k) => p[k] === true).map((k) => PART_KO[k]);
  const extra = Array.isArray(p.legalExtra) ? (p.legalExtra as string[]) : [];
  if (extra.length) out.push(`해당 층·방향 포함(${extra.map((k) => fieldLabel(`legal.${k}`)).join("·")})`);
  if (p.interiorMedia === true) out.push("다른 호실 실내 사진·영상 포함");
  return out.join(", ") || "—";
}

/**
 * 불러온 자료 검토 (ADMIN): provenance, imported parts, sibling-media count, note, complete. While REQUIRED the
 * ADMIN may edit legal / terms / est (edits clear the broker's legal confirmation). Brokers see the status only.
 */
export function ImportReviewPanel({ l, role, onChange }: { l: StaffListing; role: string; onChange: (l: StaffListing) => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useFlash("imprev");
  const info = l.importInfo;
  if (!info) return null;
  const required = l.importReview === "REQUIRED";
  const isAdmin = role === "ADMIN";

  async function confirmAll() {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ confirmed: number; listing: StaffListing }>(`/api/listings/${l.id}/media/confirm-sibling`, { method: "POST", json: { all: true } });
      setOk(`다른 호실 사진·영상 ${r.confirmed}개를 확인했습니다.`);
      onChange(r.listing);
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
  }
  async function complete() {
    setBusy(true);
    setErr(null);
    try {
      const next = await api<StaffListing>(`/api/listings/${l.id}/import-review/complete`, { method: "POST", json: note.trim() ? { note: note.trim() } : {} });
      setOk("불러온 자료 검토를 완료했습니다.");
      onChange(next);
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  }

  return (
    <section className="asec" aria-labelledby="s-imprev" style={required ? { borderColor: "var(--warnInk)" } : undefined}>
      <h2 id="s-imprev">
        불러온 자료 검토 <span className="lock">플랫폼 운영자</span>{" "}
        <span className={`bd ${required ? "pending" : "approved"}`}>{required ? "검토 필요" : "검토 완료"}</span>
      </h2>
      <dl className="grid2" style={{ margin: 0 }}>
        <div>
          <dt className="fine">불러온 매물</dt>
          <dd style={{ margin: 0 }}>
            {isAdmin && info.sourceListingId ? (
              <Link className="rowlink" href={`/admin/listings/${info.sourceListingId}`}>{info.sourceListingNo ?? info.sourceListingId}</Link>
            ) : (
              <span className="lnocol">{info.sourceListingNo ?? "—"}</span>
            )}
          </dd>
        </div>
        <div>
          <dt className="fine">범위</dt>
          <dd style={{ margin: 0 }}>{info.scope ? SCOPE_KO[info.scope] : "—"}</dd>
        </div>
        <div>
          <dt className="fine">불러온 항목</dt>
          <dd style={{ margin: 0 }}>{partsKo(info.importedParts)}</dd>
        </div>
        <div>
          <dt className="fine">불러온 시각</dt>
          <dd style={{ margin: 0 }}>{fmtDateTime(info.importedAt)}</dd>
        </div>
        <div>
          <dt className="fine">다른 호실 사진·영상 확인 대기</dt>
          <dd style={{ margin: 0 }}>
            {info.siblingMediaPending > 0 ? <span className="bd miss">{info.siblingMediaPending}개 · 미공개</span> : <span className="bd approved">없음</span>}
          </dd>
        </div>
        <div>
          <dt className="fine">공인중개사 법정 항목 확인</dt>
          <dd style={{ margin: 0 }}>
            {l.legalConfirmation.required ? <span className="bd pending">확인 대기</span> : l.legalConfirmation.confirmedAt ? <span className="bd approved">확인 {fmtDateTime(l.legalConfirmation.confirmedAt)}</span> : <span className="bd">해당 없음</span>}
          </dd>
        </div>
      </dl>
      {!required && info.review.at && (
        <p className="fine">검토 완료 {fmtDateTime(info.review.at)}{info.review.note ? ` · 메모: ${info.review.note}` : ""}</p>
      )}
      {isAdmin && required && (
        <>
          <ul className="fine" style={{ paddingLeft: 20 }}>
            <li>아래 사진·영상에서 불러온 자료의 분류가 맞는지 보고, 필요하면 분류를 바꾸거나 삭제하세요.</li>
            <li>검토 중에는 운영자도 법정 표시사항·임대 조건·부동산 추가 표시를 고칠 수 있습니다. 법정 항목을 고치면 공인중개사가 다시 확인해야 합니다.</li>
            <li>&lsquo;다른 호실 자료 · 미공개&rsquo; 사진·영상은 실제 구조가 같을 때만 확인하고, 아니면 삭제하세요.</li>
          </ul>
          {info.siblingMediaPending > 0 && (
            <div className="acts-row" style={{ marginBottom: 8 }}>
              <button className="mini" onClick={confirmAll} disabled={busy}>다른 호실 사진·영상 {info.siblingMediaPending}개 모두 확인(공개 허용)</button>
            </div>
          )}
          <label htmlFor="imprev-note">
            검토 메모 (선택)
            <textarea id="imprev-note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="예: 6층 → 7층으로 수정, 주방 사진 분류 변경" />
          </label>
          <div className="acts-row" style={{ marginTop: 8 }}>
            <button className="mini pri" onClick={complete} disabled={busy}>검토 완료</button>
            {info.siblingMediaPending > 0 && <span className="fine">다른 호실 사진·영상을 모두 확인하거나 삭제해야 완료할 수 있습니다.</span>}
          </div>
        </>
      )}
      {!isAdmin && required && <p className="fine">플랫폼 운영자가 불러온 자료를 검토하고 있습니다. 검토가 끝나야 공개(승인)됩니다.</p>}
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      <ErrorBox error={err} />
    </section>
  );
}
