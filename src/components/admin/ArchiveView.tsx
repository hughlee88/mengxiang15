"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { fmtDateTime } from "./labels";
import { formatBytes } from "./upload";

interface Group {
  listingId: string;
  listingNo: string;
  propertyNo: string | null;
  address: string;
  count: number;
  bytes: number;
  photos: number;
  videos: number;
  promoted: number;
  unused: number;
  oldest: string;
  newest: string;
}
interface Batch {
  id: string;
  code: string | null;
  state: "ready" | "downloaded" | "expired" | "purged";
  purgeDeadline: string | null;
  fileCount: number;
  totalBytes: number;
  zipSha256: string | null;
  zipBytes: number | null;
  downloadCount: number;
  downloadCompletedAt: string | null;
  purgedAt: string | null;
  purgeResult: { archived?: number; skipped?: string[]; deletedKeys?: number } | null;
  createdAt: string;
  zipUrl: string;
}
interface Overview {
  settings: { minAgeDays: number; purgeWindowDays: number };
  totals: { count: number; bytes: number; listings: number };
  listings: Group[];
  batches: Batch[];
}

const STATE_KO: Record<Batch["state"], string> = {
  ready: "내려받기 전",
  downloaded: "내려받음 · 삭제 확정 대기",
  expired: "기한 지남 (다시 묶어 주세요)",
  purged: "서버에서 삭제 완료",
};

/**
 * Form POST download into a hidden iframe: the browser streams the attachment straight to disk (no in-memory buffering
 * of multi-GB files). An error response (JSON) loads into the iframe instead → reported through `onError`.
 */
function postDownload(url: string, onError?: (e: Error) => void) {
  const name = `dl${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const frame = document.createElement("iframe");
  frame.name = name;
  frame.style.display = "none";
  frame.onload = () => {
    try {
      const text = frame.contentDocument?.body?.innerText ?? "";
      if (text) {
        const j = JSON.parse(text) as { error?: { message?: string } };
        if (j.error) onError?.(new Error(j.error.message ?? "내려받기에 실패했습니다."));
      }
    } catch {
      /* not JSON / not readable: the download itself */
    }
  };
  document.body.appendChild(frame);
  const f = document.createElement("form");
  f.method = "POST";
  f.action = url;
  f.target = name;
  f.style.display = "none";
  document.body.appendChild(f);
  f.submit();
  f.remove();
  // keep the frame for the download's lifetime (removing it may cancel the transfer in some browsers)
  setTimeout(() => frame.remove(), 6 * 3600_000);
}

/** /admin/archive — 원본 보관 (ADMIN): export raw originals to the PC as ZIP, confirm, purge; DB backup download. */
export function ArchiveView() {
  const [listing, setListing] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [applied, setApplied] = useState({ listing: "", from: "", to: "" });
  const [data, setData] = useState<Overview | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [tick, setTick] = useState(0);

  const load = useCallback(() => {
    const qs = new URLSearchParams();
    if (applied.listing.trim()) qs.set("listing", applied.listing.trim());
    if (applied.from) qs.set("from", applied.from);
    if (applied.to) qs.set("to", applied.to);
    return api<Overview>(`/api/admin/archive?${qs}`);
  }, [applied]);

  useEffect(() => {
    let live = true;
    load()
      .then((d) => {
        if (!live) return;
        setData(d);
        setErr(null);
      })
      .catch((e) => live && setErr(e));
    return () => {
      live = false;
    };
  }, [load, tick]);

  // a download in progress: poll until the server recorded the completed ZIP (then the code appears)
  const waiting = data?.batches.some((b) => b.state === "ready") ?? false;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => setTick((x) => x + 1), 5000);
    return () => clearInterval(t);
  }, [waiting]);

  async function makeBatch(body: { all?: boolean; listingIds?: string[] }) {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ batch: Batch; missingFiles: number }>("/api/admin/archive/batches", {
        method: "POST",
        json: { ...body, from: applied.from || null, to: applied.to || null },
      });
      postDownload(r.batch.zipUrl, setErr);
      setSel(new Set());
      setTick((x) => x + 1);
      if (r.missingFiles) setErr(new Error(`저장소에 파일이 없는 원본 ${r.missingFiles}개는 묶음에서 뺐습니다.`));
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  const total = data?.totals;
  const selBytes = data?.listings.filter((g) => sel.has(g.listingId)).reduce((s, g) => s + g.bytes, 0) ?? 0;

  return (
    <section>
      <h1 style={{ fontSize: 20 }}>원본 보관</h1>
      <p className="fine" style={{ marginTop: 0 }}>
        중개사가 올린 원본 사진·영상을 운영자 PC로 내려받아 보관하고, 서버에서는 지워 저장 공간을 줄입니다. 고객에게 보이는 변환된 사진·영상은 서버에 그대로 남습니다.
        계약서 사본·서류는 개인정보라 대상이 아닙니다. 자동으로 지우는 일은 없고, 내려받은 뒤 아래에서 직접 확정해야 지워집니다.
      </p>
      {data && (
        <p className="fine">
          대상: 올린 지 {data.settings.minAgeDays}일 지난 원본 중 매물 사진·영상 처리가 끝났거나 쓰이지 않은 것 · 삭제 확정은 내려받은 뒤 {data.settings.purgeWindowDays}일 안에만 할 수 있습니다.
        </p>
      )}

      <div className="filters">
        <label>
          매물 번호
          <input value={listing} onChange={(e) => setListing(e.target.value)} placeholder="R-00012" />
        </label>
        <label>
          올린 날짜부터
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          까지
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <button className="mini" onClick={() => setApplied({ listing, from, to })}>조회</button>
      </div>
      <ErrorBox error={err} />

      {total && (
        <div className="asec">
          <h2>보관할 수 있는 원본</h2>
          <p>
            <b>{total.count}개</b> · <b>{formatBytes(total.bytes)}</b> · 매물 {total.listings}건
          </p>
          <div className="acts-row">
            <button className="mini acc" disabled={busy || !total.count} onClick={() => makeBatch({ all: true })}>
              전체 ZIP 내려받기 ({formatBytes(total.bytes)})
            </button>
            <button className="mini" disabled={busy || !sel.size} onClick={() => makeBatch({ listingIds: [...sel] })}>
              고른 매물만 ZIP 내려받기 ({sel.size}건 · {formatBytes(selBytes)})
            </button>
          </div>
          <p className="fine">파일이 크면 매물별로 나눠 내려받으세요. ZIP 안에 매물별 폴더와 manifest.csv(원본 이름·sha256·크기·올린 날짜)가 들어 있습니다.</p>
          {!!data?.listings.length && (
            <table className="tbl" style={{ width: "100%" }}>
              <thead>
                <tr>
                  <th scope="col"><span className="sr-only">선택</span></th>
                  <th scope="col">매물</th>
                  <th scope="col">호실 · 주소</th>
                  <th scope="col">파일</th>
                  <th scope="col">크기</th>
                  <th scope="col">올린 기간</th>
                  <th scope="col" />
                </tr>
              </thead>
              <tbody>
                {data.listings.map((g) => (
                  <tr key={g.listingId}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`${g.listingNo} 선택`}
                        checked={sel.has(g.listingId)}
                        onChange={(e) => setSel((s) => {
                          const n = new Set(s);
                          if (e.target.checked) n.add(g.listingId);
                          else n.delete(g.listingId);
                          return n;
                        })}
                      />
                    </td>
                    <td><Link href={`/admin/listings/${g.listingId}`} translate="no">{g.listingNo}</Link></td>
                    <td>{g.propertyNo ? <span translate="no">{g.propertyNo} </span> : null}<span className="fine">{g.address}</span></td>
                    <td>사진 {g.photos} · 영상 {g.videos}<div className="fine">사용 중 {g.promoted} · 미사용 {g.unused}</div></td>
                    <td>{formatBytes(g.bytes)}</td>
                    <td className="fine">{fmtDateTime(g.oldest)} ~ {fmtDateTime(g.newest)}</td>
                    <td><button className="mini" disabled={busy} onClick={() => makeBatch({ listingIds: [g.listingId] })}>이 매물 ZIP</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {!!data?.batches.length && (
        <div className="asec">
          <h2>내려받은 묶음 · 서버에서 삭제 확정</h2>
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {data.batches.map((b) => <BatchRow key={b.id} b={b} onChanged={() => setTick((x) => x + 1)} />)}
          </ul>
        </div>
      )}

      <DbBackup />
    </section>
  );
}

function BatchRow({ b, onChanged }: { b: Batch; onChanged: () => void }) {
  const [code, setCode] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [done, setDone] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ archived: number; skipped: string[]; deletedKeys: number }>("/api/admin/archive/confirm", { method: "POST", json: { batchId: b.id, code, saved } });
      setDone(`원본 ${r.archived}개를 보관 처리하고 서버에서 파일 ${r.deletedKeys}개를 지웠습니다.${r.skipped.length ? ` (그 사이 바뀐 ${r.skipped.length}개는 건너뜀)` : ""}`);
      onChanged();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="card" style={{ marginBottom: 10 }}>
      <div className="fine">
        {fmtDateTime(b.createdAt)} · 파일 {b.fileCount}개 · {formatBytes(b.totalBytes)} · <b>{STATE_KO[b.state]}</b>
        {b.downloadCount > 0 ? ` · 내려받기 ${b.downloadCount}회` : ""}
      </div>
      {b.state === "ready" && (
        <p className="fine">
          내려받는 중이거나 아직 끝나지 않았습니다. 다 받으면 이 화면에 묶음 코드가 나타납니다.{" "}
          <button className="mini" onClick={() => postDownload(b.zipUrl, setErr)}>다시 내려받기</button>
        </p>
      )}
      {b.code && b.state !== "purged" && (
        <div>
          <div>
            묶음 코드: <b translate="no" style={{ fontSize: 18, letterSpacing: 1 }}>{b.code}</b> (ZIP 파일 이름에도 들어 있습니다)
          </div>
          {b.zipSha256 && (
            <div className="fine" style={{ overflowWrap: "anywhere" }}>
              ZIP 크기 {b.zipBytes !== null ? formatBytes(b.zipBytes) : "-"} · sha256 <span translate="no">{b.zipSha256}</span>
            </div>
          )}
          {b.purgeDeadline && <div className="fine">삭제 확정 기한: {fmtDateTime(b.purgeDeadline)}</div>}
        </div>
      )}
      {b.state === "downloaded" && (
        <div className="acts-row" style={{ marginTop: 6, flexWrap: "wrap" }}>
          <label>
            묶음 코드 입력
            <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="ABCD-EFGH" autoComplete="off" />
          </label>
          <label>
            <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> PC에 저장된 것을 확인했습니다
          </label>
          <button className="mini acc" disabled={busy || !saved || !code.trim()} onClick={confirm}>서버에서 원본 삭제 확정</button>
          <button className="mini" onClick={() => postDownload(b.zipUrl, setErr)}>다시 내려받기</button>
        </div>
      )}
      {b.state === "purged" && b.purgeResult && (
        <div className="fine">
          {fmtDateTime(b.purgedAt)} 삭제 확정 · 보관 {b.purgeResult.archived ?? 0}개 · 지운 파일 {b.purgeResult.deletedKeys ?? 0}개
          {b.purgeResult.skipped?.length ? ` · 건너뜀 ${b.purgeResult.skipped.length}개` : ""}
        </div>
      )}
      {done && <p role="status">{done}</p>}
      <ErrorBox error={err} />
    </li>
  );
}

function DbBackup() {
  const [ack, setAck] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  return (
    <div className="asec">
      <h2>DB 백업 내려받기</h2>
      <p className="missing">
        이 파일에는 고객 위챗 ID·연락처 등 <b>모든 개인정보</b>가 들어 있습니다. 암호화된 저장 장치(또는 암호를 건 압축 파일)에만 보관하고, 메신저·메일로 보내지 마세요.
        내려받을 때마다 열람 기록이 남고, 10분에 한 번만 받을 수 있습니다.
      </p>
      <label>
        <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> 개인정보가 포함된 파일임을 알고 안전하게 보관하겠습니다
      </label>
      <div className="acts-row" style={{ marginTop: 6 }}>
        <button className="mini" disabled={!ack} onClick={() => {
            setErr(null);
            postDownload("/api/admin/db-backup", setErr);
          }}>DB 백업 내려받기 (.dump)</button>
      </div>
      <ErrorBox error={err} />
      <p className="fine">복구할 때는 pg_restore 로 새 DB에 풀어 씁니다. 서버에 pg_dump가 없으면 오류 안내가 표시됩니다.</p>
    </div>
  );
}
