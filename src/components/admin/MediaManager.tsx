"use client";

import { useRef, useState } from "react";
import { DEFECT_LEVELS, MEDIA_CATEGORIES, mediaCategoriesFor, mediaCategoryLabel, SIBLING_UNIT_FLAG, type DefectLevel, type MediaCategory } from "@/lib/listing-fields";
import { api, ApiErr } from "./api";
import { ErrorBox } from "./ErrorBox";
import { ProcessBadges } from "./ContentMedia";
import type { StaffListing } from "./ListingEditor";

type M = StaffListing["media"][number];

/** defect note per customer language: zh-CN customers see noteZh, ko → noteKo, en → noteEn (each falls back to noteZh) */
const NOTE_FIELDS = [
  ["noteZh", "zh-CN", "중국어"],
  ["noteKo", "ko", "한국어"],
  ["noteEn", "en", "영어, 선택"],
] as const;

/** Read a local video's duration in the browser (sent as durationSec; the server prefers its own probe). */
function videoDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    const url = URL.createObjectURL(file);
    const done = (d: number | null) => {
      URL.revokeObjectURL(url);
      resolve(d);
    };
    v.preload = "metadata";
    v.onloadedmetadata = () => done(Number.isFinite(v.duration) ? v.duration : null);
    v.onerror = () => done(null);
    setTimeout(() => done(null), 8000);
    v.src = url;
  });
}

interface TrimAsk { file: File; category: MediaCategory; durationSec: number | null; maxSeconds: number | null; message: string }

/**
 * 사진·동영상 관리: per category upload (count/limit from MEDIA_CATEGORIES), reorder (← →), delete,
 * defect level + notes (zh / ko / en), VIDEO_TOO_LONG → offer "잘라서 올리기(allowTrim)".
 */
export function MediaManager({
  l, canEdit, canConfirmSibling = false, canMarkReference = false, onChange,
}: {
  l: StaffListing;
  canEdit: boolean;
  canConfirmSibling?: boolean;
  /** ADMIN only: 참고 이미지 표시 (customers see a small "参考图片" tag on the photo/video) */
  canMarkReference?: boolean;
  onChange: (l: StaffListing) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [trim, setTrim] = useState<TrimAsk | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});

  const cats = mediaCategoriesFor(l);
  const by = (k: MediaCategory) => l.media.filter((m) => m.category === k).sort((a, b) => a.sort - b.sort);

  async function uploadOne(file: File, category: MediaCategory, allowTrim: boolean): Promise<boolean> {
    const fd = new FormData();
    fd.set("file", file);
    fd.set("category", category);
    const isVideo = MEDIA_CATEGORIES[category].kind === "video";
    let dur: number | null = null;
    if (isVideo) {
      dur = await videoDuration(file);
      if (dur) fd.set("durationSec", String(Math.round(dur * 10) / 10));
    }
    if (allowTrim) fd.set("allowTrim", "1");
    if (category === "defects") fd.set("defectLevel", "minor");
    setBusy(`업로드 중… ${file.name}`);
    try {
      const r = await api<{ listing: StaffListing }>(`/api/listings/${l.id}/media`, { method: "POST", body: fd });
      onChange(r.listing);
      return true;
    } catch (e) {
      if (e instanceof ApiErr && e.code === "VIDEO_TOO_LONG") {
        const d = (e.details ?? {}) as { durationSec?: number; maxSeconds?: number };
        setTrim({ file, category, durationSec: d.durationSec ?? dur, maxSeconds: d.maxSeconds ?? null, message: e.message });
      } else {
        setErr(e);
      }
      return false;
    }
  }

  async function upload(category: MediaCategory, files: FileList | null) {
    if (!files?.length) return;
    setErr(null);
    setTrim(null);
    const room = MEDIA_CATEGORIES[category].max - by(category).length;
    const list = Array.from(files).slice(0, Math.max(room, 0));
    if (files.length > list.length) setErr(new Error(`${mediaCategoryLabel(l, category, "ko")}: 최대 ${MEDIA_CATEGORIES[category].max}개까지 · ${files.length - list.length}개는 제외했습니다.`));
    for (const f of list) {
      const ok = await uploadOne(f, category, false);
      if (!ok) break;
    }
    setBusy(null);
    const el = inputs.current[category];
    if (el) el.value = "";
  }

  async function run(label: string, fn: () => Promise<StaffListing>) {
    setErr(null);
    setBusy(label);
    try {
      onChange(await fn());
    } catch (e) {
      setErr(e);
    }
    setBusy(null);
  }

  const move = (k: MediaCategory, idx: number, dir: -1 | 1) => {
    const ids = by(k).map((m) => m.id);
    const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j]!, ids[idx]!];
    return run("순서 바꾸는 중…", () => api(`/api/listings/${l.id}/media/reorder`, { method: "POST", json: { category: k, ids } }));
  };
  const del = (m: M) => {
    if (!window.confirm("이 파일을 삭제할까요?")) return;
    return run("삭제 중…", () => api(`/api/listings/${l.id}/media/${m.id}`, { method: "DELETE" }));
  };
  const siblingPending = l.media.filter((m) => m.flag === SIBLING_UNIT_FLAG);
  const confirmSibling = (ids: string[] | "all") =>
    run("확인 기록 중…", async () => (await api<{ listing: StaffListing }>(`/api/listings/${l.id}/media/confirm-sibling`, { method: "POST", json: ids === "all" ? { all: true } : { ids } })).listing);
  const recategorize = (m: M, category: MediaCategory) =>
    run("분류 바꾸는 중…", () => api(`/api/listings/${l.id}/media/${m.id}`, { method: "PATCH", json: { category } }));
  const patchDefect = (m: M, body: { defectLevel?: DefectLevel; noteZh?: string; noteKo?: string; noteEn?: string }) =>
    run("저장 중…", () => api(`/api/listings/${l.id}/media/${m.id}`, { method: "PATCH", json: body }));
  const setReference = (m: M, isReference: boolean) =>
    run("저장 중…", () => api(`/api/listings/${l.id}/media/${m.id}`, { method: "PATCH", json: { isReference } }));

  return (
    <section className="asec" aria-labelledby="s-media">
      <h2 id="s-media">사진 · 동영상 <span className="lock">플랫폼·중개사</span></h2>
      {!canEdit && <p className="fine">이 계정은 사진·영상을 바꿀 수 없습니다 (보기 전용).</p>}
      <div aria-live="polite" className="fine" style={{ minHeight: 18 }}>{busy}</div>
      <ErrorBox error={err} />
      {siblingPending.length > 0 && (
        <div className="missing" role="region" aria-label="다른 호실 자료 확인" style={{ background: "var(--warn)", color: "var(--warnInk)" }}>
          <b>다른 호실에서 불러온 실내 사진·영상 {siblingPending.length}개는 고객 화면에 나오지 않습니다.</b>
          <div>실제 구조가 이 호실과 같을 때만 확인(공개 허용)하고, 다르면 삭제하세요.</div>
          {canConfirmSibling && (
            <div className="acts-row" style={{ marginTop: 6 }}>
              <button className="mini" disabled={!!busy} onClick={() => confirmSibling("all")}>{siblingPending.length}개 모두 확인</button>
            </div>
          )}
        </div>
      )}
      {trim && (
        <div className="missing" role="alert">
          <b>{trim.message}</b>
          <div>
            {trim.file.name}
            {trim.durationSec ? ` · ${trim.durationSec}초` : ""}
            {trim.maxSeconds ? ` (최대 ${trim.maxSeconds}초)` : ""}
          </div>
          <div className="acts-row" style={{ marginTop: 8 }}>
            <button
              className="mini pri"
              disabled={!!busy}
              onClick={async () => {
                const t = trim;
                setTrim(null);
                await uploadOne(t.file, t.category, true);
                setBusy(null);
              }}
            >
              잘라서 올리기(allowTrim)
            </button>
            <button className="mini" onClick={() => setTrim(null)}>취소 (직접 편집 후 다시 올리기)</button>
          </div>
          <p className="fine" style={{ margin: "6px 0 0" }}>&lsquo;잘라서 올리기&rsquo;를 고르면 서버가 앞부분 {trim.maxSeconds ?? 40}초만 남기도록 표시해 두고, 동영상 처리 단계에서 잘라냅니다.</p>
        </div>
      )}
      {cats.map((k) => {
        const def = MEDIA_CATEGORIES[k];
        const items = by(k);
        const label = mediaCategoryLabel(l, k, "ko");
        const room = def.max - items.length;
        return (
          <div className="slot" key={k}>
            <div className="row">
              <b style={{ fontSize: 14 }}>{label}</b>
              <span className="fine">{items.length} / {def.max} · {def.kind === "video" ? "동영상" : "사진"}</span>
            </div>
            {items.length > 0 && (
              <div className="thumbs">
                {items.map((m, i) => (
                  <div className="th" key={m.id}>
                    {m.kind === "video" ? (
                      <video src={m.url} poster={m.thumbUrl ?? undefined} muted controls preload="none" aria-label={`${label} ${i + 1}`} />
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element -- own /api/media
                      <img src={m.thumbUrl ?? m.url} alt={`${label} ${i + 1}`} loading="lazy" />
                    )}
                    <ProcessBadges m={m} />
                    {m.isReference && !canMarkReference && <span className="bd mt">참고 이미지</span>}
                    {canMarkReference && (
                      <label className="chkrow" style={{ fontSize: 13, minHeight: 44 }}>
                        <input type="checkbox" checked={m.isReference} disabled={!!busy} onChange={(e) => setReference(m, e.target.checked)} />
                        참고 이미지
                      </label>
                    )}
                    {m.flag === SIBLING_UNIT_FLAG && canConfirmSibling && (
                      <button className="mini sm" disabled={!!busy} onClick={() => confirmSibling([m.id])} aria-label={`${label} ${i + 1} 다른 호실 자료 확인`}>확인(공개 허용)</button>
                    )}
                    {canEdit && (
                      <select aria-label={`${label} ${i + 1} 분류 바꾸기`} value={k} disabled={!!busy} onChange={(e) => recategorize(m, e.target.value as MediaCategory)}>
                        {cats
                          .filter((c) => MEDIA_CATEGORIES[c].kind === m.kind && (c === k || by(c).length < MEDIA_CATEGORIES[c].max))
                          .map((c) => <option key={c} value={c}>{c === k ? `분류: ${mediaCategoryLabel(l, c, "ko")}` : `→ ${mediaCategoryLabel(l, c, "ko")}`}</option>)}
                      </select>
                    )}
                    {canEdit && (
                      <div className="ctl">
                        <button className="mini sm" aria-label={`${label} ${i + 1} 앞으로`} disabled={!!busy || i === 0} onClick={() => move(k, i, -1)}>←</button>
                        <button className="mini sm" aria-label={`${label} ${i + 1} 뒤로`} disabled={!!busy || i === items.length - 1} onClick={() => move(k, i, 1)}>→</button>
                        <button className="mini sm" aria-label={`${label} ${i + 1} 삭제`} disabled={!!busy} onClick={() => del(m)}>삭제</button>
                      </div>
                    )}
                    {k === "defects" && (
                      <>
                        <select
                          aria-label={`하자 ${i + 1} 정도`}
                          value={m.defectLevel ?? "minor"}
                          disabled={!canEdit || !!busy}
                          onChange={(e) => patchDefect(m, { defectLevel: e.target.value as DefectLevel })}
                        >
                          {(Object.keys(DEFECT_LEVELS) as DefectLevel[]).map((lv) => <option key={lv} value={lv}>{DEFECT_LEVELS[lv].ko}</option>)}
                        </select>
                        {NOTE_FIELDS.map(([field, lang, label]) => {
                          const key = `${m.id}:${field}`;
                          const saved = m[field] ?? "";
                          return (
                            <input
                              key={field}
                              aria-label={`하자 ${i + 1} 설명(${label})`}
                              placeholder={`설명(${label})`}
                              lang={lang}
                              maxLength={120}
                              disabled={!canEdit}
                              value={notes[key] ?? saved}
                              onChange={(e) => setNotes((n) => ({ ...n, [key]: e.target.value }))}
                              onBlur={() => {
                                const v = notes[key];
                                if (v !== undefined && v !== saved) patchDefect(m, { [field]: v });
                              }}
                            />
                          );
                        })}
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
            {canEdit && room > 0 && (
              <label className="upl">
                ＋ {def.kind === "video" ? "동영상" : "사진"} 올리기
                <input
                  ref={(el) => { inputs.current[k] = el; }}
                  type="file"
                  accept={def.kind === "video" ? "video/mp4,video/quicktime,video/webm" : "image/jpeg,image/png,image/webp"}
                  multiple={room > 1}
                  disabled={!!busy}
                  onChange={(e) => upload(k, e.target.files)}
                />
              </label>
            )}
          </div>
        );
      })}
      <p className="fine">동영상은 서버가 720p로 변환하고 썸네일을 만듭니다 (처리 중 → 완료 / 실패). 완료 전·실패한 영상은 고객 화면에 나오지 않습니다. 1개당 최대 40초(설정값), 200MB 이하. 사진은 15MB 이하 JPG·PNG·WebP. 하자 사진은 정도(중·보통·경미)와 설명(중국어·한국어, 영어는 선택)을 함께 입력합니다. 한국어·영어 설명이 없으면 그 언어 화면에도 중국어 설명이 나옵니다. 고객 화면에 &ldquo;제시된 가격은 하자를 반영한 것(as is)&rdquo; 안내가 자동 표시됩니다. &lsquo;참고 이미지&rsquo;(운영자만 지정)는 실제 매물이 아닌 예시 사진·영상이라는 뜻으로, 고객 화면에 &ldquo;参考图片&rdquo; 표시가 붙습니다.</p>
    </section>
  );
}
