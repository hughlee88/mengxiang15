"use client";

import { useState } from "react";
import { DEFECT_LEVELS, MEDIA_CATEGORIES, mediaCategoriesFor, mediaCategoryLabel, type DefectLevel, type ListingSec, type MediaCategory, type PropertyType } from "@/lib/listing-fields";
import { api, ApiErr } from "./api";
import { ErrorBox } from "./ErrorBox";
import type { StaffListing } from "./ListingEditor";
import { useMe } from "./StaffShell";
import { formatBytes, RAW_KIND_KO, RAW_STATUS_KO, type RawAsset } from "./upload";

const W3_NOTE = "W3 영상·사진 처리 기능에서 자동 처리 예정";
/** browser-displayable photos the server can promote as-is (same rule as UPLOAD.PHOTO_MIME on the server) */
const WEB_PHOTO = ["image/jpeg", "image/png", "image/webp"];

export function fmtTime(iso: string) {
  return new Date(iso).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" });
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
              {a.kind === "photo" && WEB_PHOTO.includes(a.mime) ? (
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
                  {a.kind === "video" && a.status === "uploaded" && <span className="bd">편집(40초·720p·썸네일): {W3_NOTE}</span>}
                </div>
                <div className="acts-row" style={{ marginTop: 6 }}>
                  <a className="mini" href={a.downloadUrl} download aria-label={`${a.originalName} 내려받기`}>내려받기</a>
                  {canDelete && (
                    <button className="mini" disabled={busy === a.id} onClick={() => del(a)} aria-label={`${a.originalName} 삭제`}>삭제</button>
                  )}
                </div>
                {canPromote && a.status === "uploaded" && a.kind === "photo" && (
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
  const cats = mediaCategoriesFor({ sec: listing.sec as ListingSec, ptype: listing.ptype as PropertyType | null }).filter((k) => MEDIA_CATEGORIES[k].kind === "photo");
  const [cat, setCat] = useState<MediaCategory | "">("");
  const [level, setLevel] = useState<DefectLevel>("minor");
  const [noteZh, setNoteZh] = useState("");
  const [noteKo, setNoteKo] = useState("");
  const [noteEn, setNoteEn] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [needsW3, setNeedsW3] = useState<string | null>(null);
  const id = `pr-${a.id}`;
  const lbl = (k: MediaCategory) => mediaCategoryLabel({ ptype: listing.ptype as PropertyType | null }, k, "ko");

  async function go() {
    if (!cat) {
      setErr(new Error("사진 분류를 고르세요."));
      return;
    }
    setErr(null);
    setNeedsW3(null);
    setBusy(true);
    try {
      const r = await api<{ listing: StaffListing }>(`/api/raw/${a.id}/promote`, {
        method: "POST",
        json: {
          category: cat,
          ...(cat === "defects" ? { defectLevel: level, noteZh: noteZh.trim() || null, noteKo: noteKo.trim() || null, noteEn: noteEn.trim() || null } : {}),
        },
      });
      onDone(r.listing);
    } catch (e) {
      if (e instanceof ApiErr && (e.code === "VIDEO_NEEDS_PROCESSING" || e.code === "PHOTO_NEEDS_PROCESSING")) setNeedsW3(e.message);
      else setErr(e);
      setBusy(false);
    }
  }

  if (!WEB_PHOTO.includes(a.mime)) {
    return <p className="fine" style={{ margin: "6px 0 0" }}>이 사진({a.mime})은 변환 후 쓸 수 있습니다 · {W3_NOTE}</p>;
  }
  return (
    <div className="promote" role="group" aria-label={`${a.originalName} 매물 사진으로 등록`}>
      <label htmlFor={id}>
        매물 사진 분류 (운영자)
        <select id={id} value={cat} onChange={(e) => setCat(e.target.value as MediaCategory)}>
          <option value="">분류 선택</option>
          {cats.map((k) => <option key={k} value={k}>{lbl(k)} (최대 {MEDIA_CATEGORIES[k].max})</option>)}
        </select>
      </label>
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
      <button className="mini pri" disabled={busy || !cat} onClick={go}>{busy ? "등록 중…" : "매물 사진으로 등록"}</button>
      {needsW3 && (
        <div className="missing" role="alert">
          {needsW3} · {W3_NOTE}
        </div>
      )}
      <ErrorBox error={err} />
    </div>
  );
}
