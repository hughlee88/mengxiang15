"use client";

import { fmtDateTime } from "./labels";
import { useEffect, useState } from "react";
import { DEFECT_LEVELS, MEDIA_CATEGORIES, mediaCategoriesFor, mediaCategoryLabel, type DefectLevel, type ListingSec, type MediaCategory, type PropertyType } from "@/lib/listing-fields";
import { api, ApiErr } from "./api";
import { ErrorBox } from "./ErrorBox";
import type { StaffListing } from "./ListingEditor";
import { useMe } from "./StaffShell";
import { formatBytes, RAW_KIND_KO, RAW_STATUS_KO, type RawAsset } from "./upload";

/** browser-displayable photos (preview thumbnail). HEIC/HEIF are converted to JPEG by the server on promote. */
const WEB_PHOTO = ["image/jpeg", "image/png", "image/webp"];
const DEFAULT_MAX_SECONDS = 40;

/** current media.video.maxSeconds (ADMIN settings history, newest effective value) */
let maxSecondsCache: Promise<number> | null = null;
function loadMaxSeconds(): Promise<number> {
  maxSecondsCache ??= api<{ history: { value: unknown; effectiveFrom: string }[] }>("/api/admin/settings/media.video.maxSeconds")
    .then((d) => {
      const now = Date.now();
      const cur = d.history.find((h) => Date.parse(h.effectiveFrom) <= now) ?? d.history[0];
      const v = Number(cur?.value);
      return Number.isFinite(v) && v > 0 ? v : DEFAULT_MAX_SECONDS;
    })
    .catch(() => DEFAULT_MAX_SECONDS);
  return maxSecondsCache;
}

/** duration of a stored original read from its metadata in the browser (null when the browser cannot read the format) */
function remoteDuration(url: string): Promise<number | null> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    let settled = false;
    const done = (d: number | null) => {
      if (settled) return;
      settled = true;
      v.removeAttribute("src");
      v.load();
      resolve(d);
    };
    v.preload = "metadata";
    v.muted = true;
    v.onloadedmetadata = () => done(Number.isFinite(v.duration) ? Math.round(v.duration * 10) / 10 : null);
    v.onerror = () => done(null);
    setTimeout(() => done(null), 10000);
    v.src = url;
  });
}

export function fmtTime(iso: string) {
  return fmtDateTime(iso);
}

/**
 * Uploaded originals of a listing: name, kind, size, uploader/time, status · download · delete (uploader or ADMIN,
 * only while "uploaded") · ADMIN: promote a photo into a listing media category.
 */
export function RawAssetTable({
  listing, items, onChanged, onPromoted, onDeleted,
}: {
  listing: { id: string; sec: ListingSec | string; ptype: PropertyType | string | null };
  items: RawAsset[];
  onChanged: () => void;
  onPromoted?: (l: StaffListing) => void;
  /** a file was deleted (the upload page drops it from its progress list) */
  onDeleted?: (assetId: string) => void;
}) {
  const me = useMe();
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const canPromote = me.permissions.includes("listing:raw:promote");

  async function del(a: RawAsset) {
    if (!window.confirm(`'${a.originalName}' 파일을 삭제할까요?`)) return;
    setErr(null);
    setBusy(a.id);
    try {
      await api(`/api/raw/${a.id}`, { method: "DELETE" });
      onDeleted?.(a.id);
      onChanged();
    } catch (e) {
      setErr(e);
    }
    setBusy(null);
  }

  if (!items.length) return <p className="fine">아직 올린 원본 자료가 없습니다.</p>;
  return (
    <>
      <ErrorBox error={err} />
      <ul className="rawlist" aria-label="올린 원본 자료">
        {items.map((a) => {
          const canDelete = a.status === "uploaded" && (me.role === "ADMIN" || a.uploadedBy === me.id);
          return (
            <li key={a.id} className="rawrow">
              {a.kind === "photo" && WEB_PHOTO.includes(a.mime) && a.status !== "archived" ? (
                // eslint-disable-next-line @next/next/no-img-element -- staff-only original, own /api/raw
                <img className="rthumb" src={`${a.downloadUrl}?inline=1`} alt={`${a.originalName} 미리보기`} loading="lazy" />
              ) : (
                <span className="rthumb rkind" aria-hidden="true">{a.kind === "video" ? "영상" : a.kind === "photo" ? "사진" : "PDF"}</span>
              )}
              <div className="rinfo">
                <b className="rname">{a.originalName}</b>
                <div className="fine">
                  {RAW_KIND_KO[a.kind] ?? a.kind} · {formatBytes(a.sizeBytes)} · {fmtTime(a.createdAt)} · 올린 사람 {a.uploadedBy === me.id ? `나${a.uploaderName ? ` (${a.uploaderName})` : ""}` : a.uploaderName || `직원 …${a.uploadedBy.slice(-6)}`}
                </div>
                <div className="badges">
                  <span className={`bd ${a.status === "in_use" ? "pub" : a.status === "uploaded" ? "pending" : ""}`}>{RAW_STATUS_KO[a.status] ?? a.status}</span>
                  {a.kind === "video" && a.status === "uploaded" && <span className="bd">매물 영상으로 등록하면 서버가 720p 변환·썸네일·길이 자르기를 합니다</span>}
                  {a.kind === "photo" && /^image\/hei[cf]$/.test(a.mime) && a.status === "uploaded" && <span className="bd">HEIC · 등록 시 JPG로 변환</span>}
                </div>
                <div className="acts-row" style={{ marginTop: 6 }}>
                  {a.status === "archived" ? (
                    <span className="fine">원본은 운영자 PC로 보관되었습니다. 같은 파일을 다시 올리면 복원됩니다.</span>
                  ) : (
                    <a className="mini" href={a.downloadUrl} download aria-label={`${a.originalName} 내려받기`}>내려받기</a>
                  )}
                  {canDelete && (
                    <button className="mini" disabled={busy === a.id} onClick={() => del(a)} aria-label={`${a.originalName} 삭제`}>삭제</button>
                  )}
                </div>
                {canPromote && a.status === "uploaded" && (a.kind === "photo" || a.kind === "video") && (
                  <PromotePicker listing={listing} a={a} onDone={(l) => { onChanged(); onPromoted?.(l); }} />
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function PromotePicker({ listing, a, onDone }: { listing: { id: string; sec: string; ptype: string | null }; a: RawAsset; onDone: (l: StaffListing) => void }) {
  const kind = a.kind as "photo" | "video";
  const cats = mediaCategoriesFor({ sec: listing.sec as ListingSec, ptype: listing.ptype as PropertyType | null }).filter((k) => MEDIA_CATEGORIES[k].kind === kind);
  const [cat, setCat] = useState<MediaCategory | "">("");
  const [level, setLevel] = useState<DefectLevel>("minor");
  const [noteZh, setNoteZh] = useState("");
  const [noteKo, setNoteKo] = useState("");
  const [noteEn, setNoteEn] = useState("");
  const [trimStart, setTrimStart] = useState("0");
  const [maxSec, setMaxSec] = useState<number | null>(null);
  const [dur, setDur] = useState<number | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const id = `pr-${a.id}`;
  const lbl = (k: MediaCategory) => mediaCategoryLabel({ ptype: listing.ptype as PropertyType | null }, k, "ko");

  useEffect(() => {
    if (kind !== "video") return;
    let live = true;
    loadMaxSeconds().then((m) => live && setMaxSec(m));
    remoteDuration(`${a.downloadUrl}?inline=1`).then((d) => live && setDur(d));
    return () => {
      live = false;
    };
  }, [kind, a.downloadUrl]);

  const ts = /^\d{1,5}(\.\d)?$/.test(trimStart.trim()) ? Number(trimStart.trim()) : null;
  const long = kind === "video" && dur != null && maxSec != null && dur > maxSec;

  async function go() {
    if (!cat) return setErr(new Error(kind === "video" ? "영상 분류를 고르세요." : "사진 분류를 고르세요."));
    if (kind === "video" && ts === null) return setErr(new Error("시작 위치는 초 단위 숫자로 입력하세요 (예: 0, 12.5)."));
    if (long && ts !== null && dur != null && ts >= dur) return setErr(new Error(`시작 위치가 영상 길이(${dur}초)보다 깁니다.`));
    setErr(null);
    setBusy(true);
    try {
      const r = await api<{ listing: StaffListing }>(`/api/raw/${a.id}/promote`, {
        method: "POST",
        json: {
          category: cat,
          ...(cat === "defects" ? { defectLevel: level, noteZh: noteZh.trim() || null, noteKo: noteKo.trim() || null, noteEn: noteEn.trim() || null } : {}),
          ...(kind === "video" && ts ? { trimStart: ts } : {}),
        },
      });
      onDone(r.listing);
    } catch (e) {
      if (e instanceof ApiErr && e.code === "PHOTO_CONVERT_FAILED")
        setErr(new Error(`${e.message} (원본은 그대로 남아 있습니다. 휴대폰에서 JPG로 저장해 다시 올리거나, 다른 사진을 쓰세요.)`));
      else setErr(e);
      setBusy(false);
    }
  }

  const keepTo = maxSec != null ? (ts ?? 0) + maxSec : null;
  return (
    <div className="promote" role="group" aria-label={`${a.originalName} 매물 ${kind === "video" ? "영상" : "사진"}으로 등록`}>
      <label htmlFor={id}>
        매물 {kind === "video" ? "영상" : "사진"} 분류 (운영자)
        <select id={id} value={cat} onChange={(e) => setCat(e.target.value as MediaCategory)}>
          <option value="">분류 선택</option>
          {cats.map((k) => <option key={k} value={k}>{lbl(k)} (최대 {MEDIA_CATEGORIES[k].max})</option>)}
        </select>
      </label>
      {kind === "photo" && !WEB_PHOTO.includes(a.mime) && <p className="fine" style={{ margin: 0 }}>{/^image\/hei[cf]$/.test(a.mime) ? "HEIC 사진은 등록할 때 JPG로 변환합니다." : "등록할 때 웹용 JPG로 변환·축소합니다."}</p>}
      {kind === "video" && (
        <>
          <label htmlFor={`${id}-ts`}>
            사용할 구간 시작 (초)
            <input id={`${id}-ts`} inputMode="decimal" value={trimStart} maxLength={7} onChange={(e) => setTrimStart(e.target.value)} aria-describedby={`${id}-tsh`} />
          </label>
          <p className="fine" id={`${id}-tsh`} style={{ margin: 0 }}>
            {dur === undefined ? "영상 길이를 확인하는 중…" : dur === null ? "브라우저에서 영상 길이를 읽지 못했습니다. " : `원본 길이 ${dur}초. `}
            {long
              ? `최대 ${maxSec}초를 넘는 영상입니다. ${ts ? `${ts}초부터` : "앞에서부터"} ${maxSec}초 구간(${ts ?? 0}~${Math.min(keepTo!, dur!)}초)을 사용합니다.`
              : dur != null && maxSec != null
                ? `최대 ${maxSec}초 이내라 자르지 않습니다.`
                : `최대 ${maxSec ?? DEFAULT_MAX_SECONDS}초를 넘으면 시작 위치부터 ${maxSec ?? DEFAULT_MAX_SECONDS}초 구간만 사용합니다.`}{" "}
            720p로 변환하고 썸네일을 만든 뒤(처리 중 → 완료) 고객 화면에 나옵니다.
          </p>
        </>
      )}
      {cat === "defects" && (
        <>
          <label htmlFor={`${id}-lv`}>
            하자 정도
            <select id={`${id}-lv`} value={level} onChange={(e) => setLevel(e.target.value as DefectLevel)}>
              {(Object.keys(DEFECT_LEVELS) as DefectLevel[]).map((lv) => <option key={lv} value={lv}>{DEFECT_LEVELS[lv].ko}</option>)}
            </select>
          </label>
          <label htmlFor={`${id}-note`}>
            하자 설명 (중국어)
            <input id={`${id}-note`} lang="zh-CN" maxLength={120} value={noteZh} onChange={(e) => setNoteZh(e.target.value)} />
          </label>
          <label htmlFor={`${id}-note-ko`}>
            하자 설명 (한국어)
            <input id={`${id}-note-ko`} lang="ko" maxLength={120} value={noteKo} onChange={(e) => setNoteKo(e.target.value)} />
          </label>
          <label htmlFor={`${id}-note-en`}>
            하자 설명 (영어, 선택)
            <input id={`${id}-note-en`} lang="en" maxLength={120} value={noteEn} onChange={(e) => setNoteEn(e.target.value)} />
          </label>
        </>
      )}
      <button className="mini pri" disabled={busy || !cat} onClick={go}>{busy ? "등록 중…" : kind === "video" ? "매물 영상으로 등록" : "매물 사진으로 등록"}</button>
      <ErrorBox error={err} />
    </div>
  );
}
