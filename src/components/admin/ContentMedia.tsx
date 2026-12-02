"use client";

import { useRef, useState } from "react";
import { CONTENT_MEDIA_SLOTS, type ContentType } from "@/lib/content-fields";
import { api, ApiErr } from "./api";
import { ErrorBox } from "./ErrorBox";
import { PROCESS_BD, PROCESS_KO, mediaFlagKo } from "./labels";
import type { StaffContent } from "./ContentEditor";

type Slot = "photo" | "video" | "mapWide";

/** Read a local video's duration in the browser (sent as durationSec; the server prefers its own probe). */
function videoDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    const url = URL.createObjectURL(file);
    let settled = false;
    const done = (d: number | null) => {
      if (settled) return;
      settled = true;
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

interface TrimAsk { file: File; slot: Slot; durationSec: number | null; maxSeconds: number | null; message: string }

/** processing badge: 처리 중 / 완료 / 실패 (+ failed:<CODE>, needs_trim) */
export function ProcessBadges({ m }: { m: { processStatus: string; flag: string | null; durationSec: number | null } }) {
  const f = mediaFlagKo(m.flag, m.durationSec);
  return (
    <span className="badges" style={{ marginTop: 0 }}>
      <span className={`bd ${PROCESS_BD[m.processStatus] ?? ""}`}>{PROCESS_KO[m.processStatus] ?? m.processStatus}</span>
      {f && <span className={`bd ${m.flag?.startsWith("failed:") ? "miss" : "pending"}`}>{f}</span>}
    </span>
  );
}

/**
 * Content photos / videos per slot (CONTENT_MEDIA_SLOTS): upload, reorder (← →), delete, processing status.
 * Videos longer than the limit (VIDEO_TOO_LONG) can be uploaded with allowTrim — the worker keeps the first N seconds.
 */
export function ContentMedia({ item, slug, canEdit, onChange }: { item: StaffContent; slug: string; canEdit: boolean; onChange: (c: StaffContent) => void }) {
  const type = item.type as ContentType;
  const slots = Object.entries(CONTENT_MEDIA_SLOTS[type]) as [Slot, { max: number; kind: "photo" | "video"; ko: string }][];
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [trim, setTrim] = useState<TrimAsk | null>(null);
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  const base = `/api/content/${slug}/${item.id}/media`;
  const by = (k: Slot) => item.media.filter((m) => m.category === k).sort((a, b) => a.sort - b.sort);

  async function uploadOne(file: File, slot: Slot, kind: "photo" | "video", allowTrim: boolean): Promise<boolean> {
    const fd = new FormData();
    fd.set("file", file);
    fd.set("category", slot);
    let dur: number | null = null;
    if (kind === "video") {
      dur = await videoDuration(file);
      if (dur) fd.set("durationSec", String(Math.round(dur * 10) / 10));
    }
    if (allowTrim) fd.set("allowTrim", "1");
    setBusy(`업로드 중… ${file.name}`);
    try {
      const r = await api<{ item: StaffContent }>(base, { method: "POST", body: fd });
      onChange(r.item);
      return true;
    } catch (e) {
      if (e instanceof ApiErr && e.code === "VIDEO_TOO_LONG") {
        const d = (e.details ?? {}) as { durationSec?: number; maxSeconds?: number };
        setTrim({ file, slot, durationSec: d.durationSec ?? dur, maxSeconds: d.maxSeconds ?? null, message: e.message });
      } else setErr(e);
      return false;
    }
  }

  async function upload(slot: Slot, kind: "photo" | "video", max: number, files: FileList | null) {
    if (!files?.length) return;
    setErr(null);
    setTrim(null);
    const room = max - by(slot).length;
    const list = Array.from(files).slice(0, Math.max(room, 0));
    if (files.length > list.length) setErr(new Error(`최대 ${max}개까지 · ${files.length - list.length}개는 제외했습니다.`));
    for (const f of list) if (!(await uploadOne(f, slot, kind, false))) break;
    setBusy(null);
    const el = inputs.current[slot];
    if (el) el.value = "";
  }

  async function run(label: string, fn: () => Promise<StaffContent>) {
    setErr(null);
    setBusy(label);
    try {
      onChange(await fn());
    } catch (e) {
      setErr(e);
    }
    setBusy(null);
  }
  const move = (k: Slot, idx: number, dir: -1 | 1) => {
    const ids = by(k).map((m) => m.id);
    const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j]!, ids[idx]!];
    return run("순서 바꾸는 중…", () => api(`${base}/reorder`, { method: "POST", json: { category: k, ids } }));
  };
  const del = (id: string) => {
    if (!window.confirm("이 파일을 삭제할까요?")) return;
    return run("삭제 중…", () => api(`${base}/${id}`, { method: "DELETE" }));
  };

  return (
    <section className="asec" aria-labelledby="c-media">
      <h2 id="c-media">사진 · 동영상</h2>
      {!canEdit && <p className="fine">이 계정은 사진·영상을 바꿀 수 없습니다 (보기 전용).</p>}
      <div aria-live="polite" className="fine" style={{ minHeight: 18 }}>{busy}</div>
      <ErrorBox error={err} />
      {trim && (
        <div className="missing" role="alert">
          <b>{trim.message}</b>
          <div>{trim.file.name}{trim.durationSec ? ` · ${trim.durationSec}초` : ""}{trim.maxSeconds ? ` (최대 ${trim.maxSeconds}초)` : ""}</div>
          <div className="acts-row" style={{ marginTop: 8 }}>
            <button
              className="mini pri"
              disabled={!!busy}
              onClick={async () => {
                const t = trim;
                setTrim(null);
                await uploadOne(t.file, t.slot, "video", true);
                setBusy(null);
              }}
            >
              앞에서부터 {trim.maxSeconds ?? 40}초만 쓰기
            </button>
            <button className="mini" onClick={() => setTrim(null)}>취소 (직접 편집 후 다시 올리기)</button>
          </div>
          <p className="fine" style={{ margin: "6px 0 0" }}>서버가 동영상을 720p로 변환하면서 앞부분 {trim.maxSeconds ?? 40}초만 남깁니다. 변환이 끝나기 전에는 고객 화면에 나오지 않습니다.</p>
        </div>
      )}
      {slots.map(([k, def]) => {
        const items = by(k);
        const room = def.max - items.length;
        return (
          <div className="slot" key={k}>
            <div className="row">
              <b style={{ fontSize: 14 }}>{def.ko}</b>
              <span className="fine">{items.length} / {def.max} · {def.kind === "video" ? "동영상" : "사진"}</span>
            </div>
            {items.length > 0 && (
              <div className="thumbs">
                {items.map((m, i) => (
                  <div className="th" key={m.id}>
                    {m.kind === "video" ? (
                      <video src={m.url} poster={m.thumbUrl ?? undefined} muted controls preload="none" aria-label={`${def.ko} ${i + 1}`} />
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element -- own /api/media thumbnail
                      <img src={m.thumbUrl ?? m.url} alt={`${def.ko} ${i + 1}`} loading="lazy" />
                    )}
                    <ProcessBadges m={m} />
                    {canEdit && (
                      <div className="ctl">
                        <button className="mini sm" aria-label={`${def.ko} ${i + 1} 앞으로`} disabled={!!busy || i === 0} onClick={() => move(k, i, -1)}>←</button>
                        <button className="mini sm" aria-label={`${def.ko} ${i + 1} 뒤로`} disabled={!!busy || i === items.length - 1} onClick={() => move(k, i, 1)}>→</button>
                        <button className="mini sm" aria-label={`${def.ko} ${i + 1} 삭제`} disabled={!!busy} onClick={() => del(m.id)}>삭제</button>
                      </div>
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
                  onChange={(e) => upload(k, def.kind, def.max, e.target.files)}
                />
              </label>
            )}
          </div>
        );
      })}
      <p className="fine">
        동영상은 서버가 720p로 변환하고 썸네일을 만듭니다(처리 중 → 완료). 완료 전·실패한 영상은 고객 화면에 나오지 않습니다. 사진은 JPG·PNG·WebP,
        첫 번째 사진이 목록 대표 사진이 됩니다.
      </p>
    </section>
  );
}
