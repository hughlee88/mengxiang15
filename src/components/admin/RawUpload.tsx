"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { PROPERTY_TYPES, type PropertyType } from "@/lib/listing-fields";
import { api, ApiErr } from "./api";
import { ErrorBox } from "./ErrorBox";
import { SEC_KO, STATUS_KO } from "./labels";
import type { StaffListing } from "./ListingEditor";
import { RawAssetTable } from "./RawAssets";
import { CopyNo } from "./CopyNo";
import { formatBytes, uploadErrorKo, uploadRawFile, type RawAsset, type RawList, type UploadHandle } from "./upload";

/** technical: parallel uploads per browser */
const PARALLEL = 3;

interface Row { id: string; listingNo: string; titleKo: string | null; titleZh: string | null; status: string }

type QStatus = "queued" | "uploading" | "done" | "duplicate" | "error";
interface QItem {
  key: string;
  file: File;
  listingId: string;
  status: QStatus;
  loaded: number;
  total: number;
  message?: string;
  asset?: RawAsset;
}

/** 자료 올리기 — pick a listing by 물건 번호, then drop many originals (videos / photos / documents). Phone-friendly. */
export function RawUpload({ initialNo }: { initialNo: string }) {
  const [no, setNo] = useState(initialNo);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [l, setL] = useState<StaffListing | null>(null);
  const [lookupErr, setLookupErr] = useState<unknown>(null);
  const [looking, setLooking] = useState(false);
  const [raw, setRaw] = useState<RawList | null>(null);
  const [rawErr, setRawErr] = useState<unknown>(null);
  const [queue, setQueue] = useState<QItem[]>([]);
  const [drag, setDrag] = useState(false);
  const pending = useRef<QItem[]>([]);
  const active = useRef(0);
  const handles = useRef<Record<string, UploadHandle>>({});
  const inputRef = useRef<HTMLInputElement | null>(null);
  const seq = useRef(0);

  const busy = queue.some((q) => q.status === "uploading" || q.status === "queued");

  useEffect(() => {
    api<{ items: Row[] }>("/api/listings?take=100").then(
      (d) => setRows(d.items),
      () => setRows([]),
    );
  }, []);

  const loadRaw = useCallback(async (listingId: string) => {
    try {
      setRaw(await api<RawList>(`/api/listings/${listingId}/raw`));
      setRawErr(null);
    } catch (e) {
      setRawErr(e);
    }
  }, []);

  const lookup = useCallback(
    async (value: string) => {
      const v = value.trim();
      if (!v) return;
      setLookupErr(null);
      setLooking(true);
      try {
        const found = await api<StaffListing>(`/api/listings/by-no/${encodeURIComponent(v)}`);
        setL(found);
        setNo(found.listingNo);
        setRaw(null);
        const u = new URL(window.location.href);
        u.searchParams.set("no", found.listingNo);
        window.history.replaceState(null, "", u);
        await loadRaw(found.id);
      } catch (e) {
        setL(null);
        setRaw(null);
        // a wrong ?no= must not stay in the address (reload / share would repeat the failed lookup)
        const u = new URL(window.location.href);
        if (u.searchParams.has("no")) {
          u.searchParams.delete("no");
          window.history.replaceState(null, "", u);
        }
        setLookupErr(e instanceof ApiErr && e.status === 404 ? new Error(`물건 번호 '${v}'를 찾을 수 없습니다. 번호를 확인하세요 (예: R-00012).`) : e);
      }
      setLooking(false);
    },
    [loadRaw],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- ?no= from the URL (e.g. link from the editor)
    if (initialNo) lookup(initialNo);
  }, [initialNo, lookup]);

  const patch = (key: string, p: Partial<QItem>) => setQueue((qs) => qs.map((q) => (q.key === key ? { ...q, ...p } : q)));

  const pump = useCallback(() => {
    const step = () => {
      while (active.current < PARALLEL && pending.current.length) {
        const item = pending.current.shift()!;
        active.current++;
        patch(item.key, { status: "uploading" });
        const h = uploadRawFile(item.listingId, item.file, (loaded, total) => patch(item.key, { loaded, total }));
        handles.current[item.key] = h;
        h.promise
          .then(
            (r) => {
              patch(item.key, {
                status: r.duplicate ? "duplicate" : "done",
                loaded: item.file.size,
                asset: r.asset,
                message: r.duplicate ? `같은 파일이 이미 올라가 있어 다시 저장하지 않았습니다 (기존: ${r.asset.originalName}).` : undefined,
              });
              void loadRaw(item.listingId);
            },
            (e) => patch(item.key, { status: "error", message: uploadErrorKo(e) }),
          )
          .finally(() => {
            delete handles.current[item.key];
            active.current--;
            step();
          });
      }
    };
    step();
  }, [loadRaw]);

  function addFiles(files: FileList | File[] | null) {
    if (!l || !files) return;
    const list = Array.from(files);
    if (!list.length) return;
    const items: QItem[] = list.map((f) => ({ key: `q${++seq.current}`, file: f, listingId: l.id, status: "queued", loaded: 0, total: f.size }));
    setQueue((qs) => [...qs, ...items]);
    pending.current.push(...items);
    pump();
    if (inputRef.current) inputRef.current.value = "";
  }

  function retry(q: QItem) {
    const item: QItem = { ...q, status: "queued", loaded: 0, message: undefined };
    patch(q.key, item);
    pending.current.push(item);
    pump();
  }
  function cancel(q: QItem) {
    if (q.status === "queued") {
      pending.current = pending.current.filter((p) => p.key !== q.key);
      patch(q.key, { status: "error", message: "업로드를 취소했습니다." });
    } else handles.current[q.key]?.abort();
  }

  const cover = l ? l.media.find((m) => m.category === "main") ?? l.media.find((m) => m.kind === "photo") : null;
  const title = l ? l.i18n.ko?.title || l.i18n["zh-CN"]?.title || "(제목 없음)" : "";
  const doneCount = queue.filter((q) => q.status === "done" || q.status === "duplicate").length;
  const errCount = queue.filter((q) => q.status === "error").length;

  return (
    <div className="upwrap">
      <h1 style={{ fontSize: 20, margin: "0 0 10px" }}>자료 올리기</h1>
      <p className="msg-ok" style={{ margin: "0 0 12px" }}>분류·편집 없이 원본 그대로 올리면 됩니다. 영상 편집과 사진 분류는 플랫폼이 처리합니다.</p>

      <section className="asec" aria-labelledby="s-pick">
        <h2 id="s-pick">1. 물건 번호</h2>
        <form
          className="acts-row"
          onSubmit={(e) => {
            e.preventDefault();
            lookup(no);
          }}
        >
          <label htmlFor="up-no" style={{ flex: "1 1 160px" }}>
            물건 번호 입력
            <input id="up-no" value={no} onChange={(e) => setNo(e.target.value)} placeholder="예: R-00012" autoCapitalize="characters" autoComplete="off" disabled={busy} />
          </label>
          <button className="mini pri" type="submit" disabled={looking || busy || !no.trim()} style={{ alignSelf: "end" }}>
            {looking ? "찾는 중…" : "찾기"}
          </button>
        </form>
        {rows && rows.length > 0 && (
          <label htmlFor="up-pick" style={{ marginTop: 8 }}>
            또는 내 매물에서 고르기
            <select
              id="up-pick"
              value={l?.listingNo ?? ""}
              disabled={busy}
              onChange={(e) => {
                if (e.target.value) lookup(e.target.value);
              }}
            >
              <option value="">매물 선택</option>
              {rows.map((r) => (
                <option key={r.id} value={r.listingNo}>
                  {r.listingNo} · {r.titleKo || r.titleZh || "(제목 없음)"} · {STATUS_KO[r.status]}
                </option>
              ))}
            </select>
          </label>
        )}
        {busy && <p className="fine">업로드 중에는 매물을 바꿀 수 없습니다.</p>}
        <ErrorBox error={lookupErr} />
        {l && (
          <div className="upcard" aria-live="polite">
            {cover?.kind === "photo" ? (
              // eslint-disable-next-line @next/next/no-img-element -- own /api/media
              <img className="rthumb" src={cover.url} alt="" />
            ) : (
              <span className="rthumb rkind" aria-hidden="true">{l.sec === "rent" ? "임대" : "부동산"}</span>
            )}
            <div>
              <CopyNo no={l.listingNo} />
              <b style={{ display: "block", marginTop: 4 }}>{title}</b>
              <div className="badges">
                <span className={`bd ${l.status}`}>{STATUS_KO[l.status]}</span>
                <span className="bd">{l.sec === "rent" ? SEC_KO.rent : `${SEC_KO.estate} · ${PROPERTY_TYPES[l.ptype as PropertyType]?.ko ?? ""}`}</span>
                <span className="bd">{l.office.name}</span>
              </div>
              <Link className="fine" href={`/admin/listings/${l.id}`}>매물 정보 열기 →</Link>
            </div>
          </div>
        )}
      </section>

      {l && (
        <section className="asec" aria-labelledby="s-files">
          <h2 id="s-files">2. 파일 올리기 · {l.listingNo}</h2>
          <label
            className={`drop ${drag ? "on" : ""}`}
            htmlFor="up-files"
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              addFiles(e.dataTransfer.files);
            }}
          >
            <b>여기를 눌러 파일 선택</b>
            <span className="fine">또는 파일을 끌어다 놓으세요 · 동영상·사진·서류(PDF) 여러 개를 한 번에 올릴 수 있습니다</span>
            {raw && (
              <span className="fine">
                최대 크기: 동영상 {formatBytes(raw.limits.video)} · 사진 {formatBytes(raw.limits.photo)} · 서류 {formatBytes(raw.limits.document)}
              </span>
            )}
            <input
              id="up-files"
              ref={inputRef}
              type="file"
              multiple
              accept="video/*,image/*,application/pdf"
              onChange={(e) => addFiles(e.target.files)}
              aria-describedby="up-files-hint"
            />
          </label>
          <p id="up-files-hint" className="fine">동영상: MP4·MOV·WebM · 사진: JPG·PNG·WebP·HEIC · 서류: PDF·JPG·PNG. 한 번에 {PARALLEL}개씩 올립니다.</p>

          {queue.length > 0 && (
            <>
              <p className="fine" role="status">
                완료 {doneCount} / {queue.length}
                {errCount ? ` · 실패 ${errCount}` : ""}
              </p>
              <ul className="upq" aria-label="업로드 진행 상황">
                {queue.map((q) => {
                  const pct = q.total ? Math.min(100, Math.round((q.loaded / q.total) * 100)) : 0;
                  return (
                    <li key={q.key} className={`upi ${q.status}`}>
                      <div className="row">
                        <b className="rname">{q.file.name}</b>
                        <span className="fine">{formatBytes(q.file.size)}</span>
                      </div>
                      <progress max={100} value={q.status === "done" || q.status === "duplicate" ? 100 : pct} aria-label={`${q.file.name} 업로드 진행률`} />
                      <div className="row">
                        <span className="fine">
                          {q.status === "queued" && "대기 중"}
                          {q.status === "uploading" && `올리는 중 ${pct}%`}
                          {q.status === "done" && "완료"}
                          {q.status === "duplicate" && "중복 파일"}
                          {q.status === "error" && "실패"}
                        </span>
                        {(q.status === "queued" || q.status === "uploading") && (
                          <button className="mini sm" onClick={() => cancel(q)} aria-label={`${q.file.name} 업로드 취소`}>취소</button>
                        )}
                        {q.status === "error" && (
                          <button className="mini sm" onClick={() => retry(q)} aria-label={`${q.file.name} 다시 올리기`}>다시</button>
                        )}
                      </div>
                      {q.message && <div className={q.status === "error" ? "missing" : "fine"} role={q.status === "error" ? "alert" : undefined}>{q.message}</div>}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </section>
      )}

      {l && (
        <section className="asec" aria-labelledby="s-list">
          <h2 id="s-list">3. 올린 원본 자료 {raw ? `(${raw.items.length})` : ""}</h2>
          <ErrorBox error={rawErr} />
          {!raw && !rawErr && <p className="fine" role="status">불러오는 중…</p>}
          {raw && (
            <RawAssetTable
              listing={l}
              items={raw.items}
              onChanged={() => loadRaw(l.id)}
              onPromoted={setL}
              onDeleted={(assetId) => setQueue((qs) => qs.filter((q) => q.asset?.id !== assetId))}
            />
          )}
        </section>
      )}
    </div>
  );
}
