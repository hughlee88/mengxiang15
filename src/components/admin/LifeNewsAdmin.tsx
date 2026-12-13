"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { fmtKst } from "./SettlementCommon";
import { withEulReul } from "@/lib/josa";

/** same limits as src/server/life-news.ts LIFE_NEWS_LIMITS (kept here so the client bundle has no server import) */
const MAX = { title: 60, body: 200, tags: 5 } as const;

interface Item {
  id: string; titleKo: string; bodyKo: string; tagsKo: string[]; titleZh: string; bodyZh: string; tagsZh: string[];
  imageUrl: string | null; hidden: boolean; createdAt: string; updatedAt: string;
}
/** what the editor hands back: the texts, a newly chosen picture, or "remove the current picture" */
interface Save { d: Draft; file: File | null; removeImage: boolean }
const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp";
/** same as UPLOAD.PHOTO_MAX_BYTES (src/server/config.ts) — the server decides; this only warns early */
const IMAGE_MAX_MB = 15;
interface Draft { titleKo: string; bodyKo: string; tagsKo: string; titleZh: string; bodyZh: string; tagsZh: string; hidden: boolean }
const EMPTY: Draft = { titleKo: "", bodyKo: "", tagsKo: "", titleZh: "", bodyZh: "", tagsZh: "", hidden: false };

const len = (s: string) => [...s.trim()].length;
const tagList = (s: string) => [...new Set(s.split(/[\s,，、#]+/).map((t) => t.trim()).filter(Boolean))];
const tagText = (a: string[]) => a.map((t) => `#${t}`).join(" ");

/** /admin/life-news — ADMIN: 제주 생활 소식 (customer 济州生活 / 제주 생활 button) — write, hide, delete */
export function LifeNewsAdmin() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ id: string | null; d: Draft; imageUrl: string | null } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setItems((await api<{ items: Item[] }>("/api/admin/life-news")).items);
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
  }, [load]);

  async function act(msg: string, fn: () => Promise<unknown>, done: string) {
    if (!window.confirm(msg)) return;
    setBusy(true);
    setOk(null);
    try {
      await fn();
      setOk(done);
      setErr(null);
      await load();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1 style={{ fontSize: 20, margin: "0 0 6px" }}>제주 생활 소식</h1>
      <p className="fine" style={{ marginTop: 0 }}>
        고객 화면 맨 위 오른쪽 &lsquo;济州生活&rsquo; 버튼에 보이는 소식입니다. 제목 · 내용({MAX.body}자 이내) · 해시태그로 씁니다.
        내용 대신(또는 내용과 함께) 그림 한 장을 올릴 수도 있습니다.
        중국어 화면에는 중국어, 한국어 화면에는 한국어가 보입니다. 숨긴 소식은 고객에게 보이지 않고, 삭제한 소식은 되살릴 수 없습니다.
      </p>
      {!edit && <p><button className="mini pri" type="button" onClick={() => { setOk(null); setEdit({ id: null, d: EMPTY, imageUrl: null }); }}>＋ 새 소식 쓰기</button></p>}
      {edit && (
        <Editor
          key={edit.id ?? "new"}
          initial={edit.d}
          imageUrl={edit.imageUrl}
          isNew={!edit.id}
          busy={busy}
          onCancel={() => setEdit(null)}
          onSave={async ({ d, file, removeImage }: Save) => {
            setBusy(true);
            setOk(null);
            let id = edit.id;
            try {
              const body = { ...d, tagsKo: tagList(d.tagsKo), tagsZh: tagList(d.tagsZh) };
              // the texts need the new picture (no body, or a visible post with no Chinese body): save hidden first,
              // upload the picture, then show it — the server never holds a visible post without its body or picture
              const hiddenFirst = !!file && !edit.imageUrl && (!d.bodyKo.trim() || (!d.hidden && !d.bodyZh.trim()));
              const json = hiddenFirst ? { ...body, hidden: true, withImage: true } : body;
              if (id) await api(`/api/admin/life-news/${id}`, { method: "PUT", json });
              else id = (await api<{ id: string }>("/api/admin/life-news", { method: "POST", json })).id;
              if (file) {
                const fd = new FormData();
                fd.append("file", file);
                await api(`/api/admin/life-news/${id}/image`, { method: "PUT", body: fd });
                if (hiddenFirst && !d.hidden) await api(`/api/admin/life-news/${id}`, { method: "PATCH", json: { hidden: false } });
              } else if (removeImage) {
                await api(`/api/admin/life-news/${id}/image`, { method: "DELETE" });
              }
              setOk(edit.id ? "수정했습니다." : d.hidden ? "숨김으로 저장했습니다." : "올렸습니다. 고객 화면에 바로 보입니다.");
              setEdit(null);
              setErr(null);
            } catch (e) {
              setErr(e);
              // the texts may already be saved (hidden) — keep editing that post instead of creating a second one
              if (id && !edit.id) setEdit({ ...edit, id, d: { ...d, hidden: true } });
            } finally {
              await load();
              setBusy(false);
            }
          }}
        />
      )}
      {ok && <p className="rs-note" role="status">{ok}</p>}
      <ErrorBox error={err} />
      {!items && !err && <div className="empty" role="status">불러오는 중…</div>}
      {items && items.length === 0 && <p className="empty">아직 소식이 없습니다.</p>}
      {items && items.length > 0 && (
        <ul className="cards" style={{ listStyle: "none", padding: 0, display: "grid", gap: 10 }}>
          {items.map((x) => (
            <li key={x.id} className="asec" style={{ margin: 0, opacity: x.hidden ? 0.7 : 1 }}>
              <div className="row" style={{ justifyContent: "space-between", alignItems: "start", gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <b>{x.titleKo}</b> {x.hidden ? <span className="bd hidden">숨김</span> : <span className="bd approved">공개 중</span>}
                  {x.imageUrl && (
                    <a href={x.imageUrl} target="_blank" rel="noopener" style={{ display: "block", margin: "4px 0" }}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- private staff image route */}
                      <img src={x.imageUrl} alt="올린 그림" style={{ display: "block", width: "100%", maxWidth: 220, height: "auto", maxHeight: 160, objectFit: "contain", borderRadius: 8 }} />
                    </a>
                  )}
                  {x.bodyKo && <p style={{ margin: "4px 0" }}>{x.bodyKo}</p>}
                  {x.tagsKo.length > 0 && <p className="fine" style={{ margin: 0 }}>{tagText(x.tagsKo)}</p>}
                  <details style={{ marginTop: 4 }}>
                    <summary className="fine">중국어로 보기</summary>
                    <b lang="zh-CN">{x.titleZh || "(중국어 제목 없음)"}</b>
                    <p lang="zh-CN" style={{ margin: "4px 0" }}>{x.bodyZh || (x.imageUrl ? "(내용 없음 · 그림만)" : "(중국어 내용 없음)")}</p>
                    {x.tagsZh.length > 0 && <p lang="zh-CN" className="fine" style={{ margin: 0 }}>{tagText(x.tagsZh)}</p>}
                  </details>
                  <p className="fine" style={{ margin: "4px 0 0" }}>올린 때 {fmtKst(x.createdAt)}{x.updatedAt !== x.createdAt ? ` · 고친 때 ${fmtKst(x.updatedAt)}` : ""}</p>
                </div>
                <div className="acts-row" style={{ flex: "none", flexDirection: "column", alignItems: "stretch" }}>
                  <button className="mini" type="button" disabled={busy} onClick={() => { setOk(null); setEdit({ id: x.id, imageUrl: x.imageUrl, d: { titleKo: x.titleKo, bodyKo: x.bodyKo, tagsKo: tagText(x.tagsKo), titleZh: x.titleZh, bodyZh: x.bodyZh, tagsZh: tagText(x.tagsZh), hidden: x.hidden } }); window.scrollTo({ top: 0 }); }}>수정</button>
                  {x.hidden ? (
                    <button className="mini" type="button" disabled={busy} onClick={() => act(`${withEulReul(`'${x.titleKo}'`)} 고객 화면에 다시 보이게 할까요?`, () => api(`/api/admin/life-news/${x.id}`, { method: "PATCH", json: { hidden: false } }), "다시 보이게 했습니다.")}>다시 보이기</button>
                  ) : (
                    <button className="mini" type="button" disabled={busy} onClick={() => act(`${withEulReul(`'${x.titleKo}'`)} 숨길까요?\n고객 화면에서 바로 사라지고, 나중에 다시 보이게 할 수 있습니다.`, () => api(`/api/admin/life-news/${x.id}`, { method: "PATCH", json: { hidden: true } }), "숨겼습니다.")}>숨기기</button>
                  )}
                  <button className="mini" type="button" disabled={busy} onClick={() => act(`${withEulReul(`'${x.titleKo}'`)} 삭제할까요?\n삭제하면 되살릴 수 없습니다. 잠시 내리려면 '숨기기'를 쓰세요.`, () => api(`/api/admin/life-news/${x.id}`, { method: "DELETE" }), "삭제했습니다.")}>삭제</button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Counter({ v, max }: { v: string; max: number }) {
  const n = len(v);
  return <span className={n > max ? "warnt" : "fine"} aria-live="polite">{n}/{max}자</span>;
}

function Editor({ initial, imageUrl, isNew, busy, onSave, onCancel }: { initial: Draft; imageUrl: string | null; isNew: boolean; busy: boolean; onSave: (s: Save) => void; onCancel: () => void }) {
  const [d, setD] = useState<Draft>(initial);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [removeImage, setRemoveImage] = useState(false);
  const [fileErr, setFileErr] = useState<string | null>(null);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const hasImage = !!file || (!!imageUrl && !removeImage);
  function pick(f: File | null) {
    setFileErr(null);
    if (f && !IMAGE_ACCEPT.split(",").includes(f.type)) { setFileErr("JPG · PNG · WebP 그림만 올릴 수 있습니다."); return; }
    if (f && f.size > IMAGE_MAX_MB * 1024 * 1024) { setFileErr(`그림 파일이 너무 큽니다 (${IMAGE_MAX_MB}MB 이하).`); return; }
    setFile(f);
    setPreview(f ? URL.createObjectURL(f) : null);
    if (f) setRemoveImage(false);
  }
  const [mtErr, setMtErr] = useState<unknown>(null);
  const [mtBusy, setMtBusy] = useState(false);
  const set = (k: keyof Draft) => (e: { target: { value: string } }) => setD((p) => ({ ...p, [k]: e.target.value }));
  const tooLong = len(d.titleKo) > MAX.title || len(d.bodyKo) > MAX.body || len(d.titleZh) > MAX.title || len(d.bodyZh) > MAX.body || tagList(d.tagsKo).length > MAX.tags || tagList(d.tagsZh).length > MAX.tags;
  const zhMissing = !d.titleZh.trim() || (!d.bodyZh.trim() && !hasImage);
  const bodyMissing = !d.bodyKo.trim() && !hasImage;
  const canSave = !busy && !tooLong && d.titleKo.trim() !== "" && !bodyMissing && (d.hidden || !zhMissing);

  async function translate() {
    setMtBusy(true);
    setMtErr(null);
    try {
      const r = await api<{ titleZh: string; bodyZh: string; tagsZh: string[] }>("/api/admin/life-news/translate", { method: "POST", json: { titleKo: d.titleKo, bodyKo: d.bodyKo, tagsKo: tagList(d.tagsKo) } });
      setD((p) => ({ ...p, titleZh: r.titleZh, bodyZh: r.bodyZh, tagsZh: tagText(r.tagsZh) }));
    } catch (e) {
      setMtErr(e);
    } finally {
      setMtBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (canSave) onSave({ d, file, removeImage: removeImage && !file });
  }

  return (
    <form className="asec" onSubmit={submit} aria-label={isNew ? "새 소식 쓰기" : "소식 수정"} style={{ display: "grid", gap: 8 }}>
      <h2 style={{ margin: 0 }}>{isNew ? "새 소식 쓰기" : "소식 수정"}</h2>
      <label>제목 (한국어) <Counter v={d.titleKo} max={MAX.title} /><input value={d.titleKo} onChange={set("titleKo")} required /></label>
      <label>내용 (한국어) <Counter v={d.bodyKo} max={MAX.body} /><textarea rows={4} value={d.bodyKo} onChange={set("bodyKo")} required={!hasImage} /></label>
      <fieldset style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 8, margin: 0 }}>
        <legend>그림 한 장 (선택)</legend>
        <p className="fine" style={{ margin: "0 0 6px" }}>
          그림이 있으면 내용은 비워도 됩니다. 그림 하나가 중국어·한국어 화면에 함께 보이므로, 그림 속 글자는 <b>중국어</b>로 만드는 것이 좋습니다. JPG · PNG · WebP. 사진 속 위치 정보는 지우고 저장합니다.
        </p>
        {(preview || (imageUrl && !removeImage)) && (
          // eslint-disable-next-line @next/next/no-img-element -- local preview / private staff image route
          <img src={preview ?? imageUrl ?? ""} alt="그림 미리보기" style={{ display: "block", maxWidth: "100%", maxHeight: 240, borderRadius: 8, marginBottom: 6 }} />
        )}
        <div className="acts-row">
          <label className="mini" style={{ cursor: "pointer" }}>
            {hasImage ? "다른 그림으로 바꾸기" : "그림 고르기"}
            <input type="file" accept={IMAGE_ACCEPT} onChange={(e) => { pick(e.target.files?.[0] ?? null); e.target.value = ""; }} style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} />
          </label>
          {file && <button className="mini" type="button" onClick={() => pick(null)}>고른 그림 취소</button>}
          {!file && imageUrl && !removeImage && <button className="mini" type="button" onClick={() => setRemoveImage(true)}>그림 지우기</button>}
          {!file && imageUrl && removeImage && <span className="fine">저장하면 그림이 지워집니다. <button className="mini" type="button" onClick={() => setRemoveImage(false)}>되돌리기</button></span>}
        </div>
        {fileErr && <p className="fine warnt" role="alert" style={{ margin: "6px 0 0" }}>{fileErr}</p>}
      </fieldset>
      <label>해시태그 (한국어, {MAX.tags}개까지) <input value={d.tagsKo} onChange={set("tagsKo")} placeholder="#생활 #교통" /></label>
      <div>
        <button className="mini" type="button" onClick={translate} disabled={mtBusy || !d.titleKo.trim()}>{mtBusy ? "번역 중…" : "중국어 자동 번역 채우기"}</button>{" "}
        <span className="fine">자동 번역은 초안입니다. 저장 전에 꼭 읽어 보고 고치세요.</span>
        <ErrorBox error={mtErr} />
      </div>
      <label lang="ko">제목 (중국어) <Counter v={d.titleZh} max={MAX.title} /><input lang="zh-CN" value={d.titleZh} onChange={set("titleZh")} /></label>
      <label>내용 (중국어) <Counter v={d.bodyZh} max={MAX.body} /><textarea lang="zh-CN" rows={4} value={d.bodyZh} onChange={set("bodyZh")} /></label>
      <label>해시태그 (중국어) <input lang="zh-CN" value={d.tagsZh} onChange={set("tagsZh")} placeholder="#生活 #交通" /></label>
      <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <input type="checkbox" checked={d.hidden} onChange={(e) => setD((p) => ({ ...p, hidden: e.target.checked }))} /> 숨김으로 저장 (고객에게 아직 보이지 않음)
      </label>
      {bodyMissing && <p className="fine warnt" style={{ margin: 0 }}>한국어 내용을 쓰거나 그림을 고르세요.</p>}
      {!d.hidden && zhMissing && <p className="fine warnt" style={{ margin: 0 }}>{hasImage ? "고객에게 보이려면 중국어 제목이 필요합니다." : "고객에게 보이려면 중국어 제목과 내용(또는 그림)이 필요합니다."} 아직 없으면 &lsquo;숨김으로 저장&rsquo;을 고르세요.</p>}
      <div className="acts-row">
        <button className="mini pri" type="submit" disabled={!canSave}>{busy ? "저장 중…" : d.hidden ? "숨김으로 저장" : isNew ? "올리기" : "저장"}</button>
        <button className="mini" type="button" onClick={onCancel} disabled={busy}>취소</button>
      </div>
    </form>
  );
}
