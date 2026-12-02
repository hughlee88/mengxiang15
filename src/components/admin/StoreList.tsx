"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { listStores } from "@/server/stores/service";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { STORE_STATUS_BD, STORE_STATUS_KO } from "./labels";
import { EMPTY_STORE, StoreForm } from "./StoreForm";

type ListResp = Awaited<ReturnType<typeof listStores>>;
type Row = ListResp["items"][number];

/** QR 매장 목록 (ADMIN): search, status filter, masked bank / business data, bulk QR PDF, new store form. */
export function StoreList() {
  const router = useRouter();
  const [qText, setQText] = useState("");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);

  const load = useCallback(
    async (cursor?: string) => {
      const qs = new URLSearchParams({ take: "100" });
      if (q.trim()) qs.set("q", q.trim());
      if (status) qs.set("status", status);
      if (cursor) qs.set("cursor", cursor);
      try {
        const d = await api<ListResp>(`/api/admin/stores?${qs}`);
        setRows((p) => (cursor && p ? [...p, ...d.items] : d.items));
        setNext(d.nextCursor);
        setErr(null);
      } catch (e) {
        setErr(e);
        if (!cursor) setRows([]);
      }
    },
    [q, status],
  );
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch for the current filters
    load();
  }, [load]);

  const toggle = (id: string) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const allShown = !!rows?.length && rows.every((r) => sel.has(r.id));

  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <h1 style={{ fontSize: 20, margin: 0 }}>QR 매장</h1>
        <button className="mini acc" aria-expanded={creating} onClick={() => setCreating((v) => !v)}>{creating ? "등록 닫기" : "＋ 새 매장 등록"}</button>
      </div>
      {creating && (
        <section className="asec" aria-labelledby="s-new">
          <h2 id="s-new">새 매장 등록</h2>
          <p className="fine" style={{ marginTop: 0 }}>매장 번호(S0001…)는 저장할 때 자동으로 정해지고 바꿀 수 없습니다. QR은 이 번호로 만들어집니다.</p>
          <StoreForm
            initial={EMPTY_STORE}
            submitLabel="매장 등록"
            onSubmit={async (b) => {
              const s = await api<{ id: string }>("/api/admin/stores", { method: "POST", json: b });
              router.push(`/admin/stores/${s.id}?new=1`);
            }}
          />
        </section>
      )}

      <form
        className="filters"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          setQ(qText);
        }}
      >
        <label htmlFor="sq" style={{ flex: "1 1 220px" }}>
          검색
          <input id="sq" type="search" value={qText} onChange={(e) => setQText(e.target.value)} placeholder="매장 번호, 이름, 주소" maxLength={80} />
        </label>
        <button className="mini pri" type="submit">검색</button>
        {q && <button className="mini" type="button" onClick={() => { setQText(""); setQ(""); }}>지우기</button>}
        <label>
          상태
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">전체</option>
            {Object.entries(STORE_STATUS_KO).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
          </select>
        </label>
      </form>

      <div className="acts-row" style={{ marginBottom: 10 }}>
        <span className="fine">QR 인쇄용 PDF (A6, 매장당 1장):</span>
        {sel.size > 0 ? (
          <a className="mini pri" href={`/api/admin/stores/qr.pdf?ids=${[...sel].join(",")}`} download>선택한 {sel.size}곳 PDF</a>
        ) : (
          <span className="mini" aria-disabled="true" style={{ opacity: 0.5 }}>선택한 매장 PDF</span>
        )}
        <a className="mini" href="/api/admin/stores/qr.pdf?status=ACTIVE" download>운영 중 전체 PDF</a>
        {sel.size > 0 && <button className="mini" onClick={() => setSel(new Set())}>선택 해제</button>}
      </div>

      <ErrorBox error={err} />
      {rows === null ? (
        <div className="empty" role="status">불러오는 중…</div>
      ) : rows.length === 0 ? (
        <div className="empty">{q ? `'${q}'에 맞는 매장이 없습니다.` : "등록된 매장이 없습니다."}</div>
      ) : (
        <div className="tblwrap">
          <table className="tbl">
            <caption className="sr-only">매장 목록 (매장 번호순)</caption>
            <thead>
              <tr>
                <th scope="col">
                  <label className="chkcell">
                    <input type="checkbox" checked={allShown} onChange={() => setSel(allShown ? new Set() : new Set(rows.map((r) => r.id)))} />
                    <span className="sr-only">보이는 매장 모두 선택</span>
                  </label>
                </th>
                <th scope="col">매장</th>
                <th scope="col">상태</th>
                <th scope="col">대표자 · 연락처</th>
                <th scope="col">정산 계좌</th>
                <th scope="col">사업자등록번호</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <label className="chkcell">
                      <input type="checkbox" checked={sel.has(r.id)} onChange={() => toggle(r.id)} />
                      <span className="sr-only">{r.code} 선택</span>
                    </label>
                  </td>
                  <td>
                    <Link href={`/admin/stores/${r.id}`} className="stcell">
                      {r.photoUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element -- own admin photo route
                        <img src={`${r.photoUrl}?v=thumb`} alt="" loading="lazy" />
                      ) : (
                        <span className="noph" aria-hidden="true">{r.name.slice(0, 1)}</span>
                      )}
                      <span>
                        <span className="lnocol" translate="no">{r.code}</span> <b>{r.name}</b>
                        <span className="fine" style={{ display: "block" }}>{[r.industry, r.addr].filter(Boolean).join(" · ")}</span>
                      </span>
                    </Link>
                  </td>
                  <td><span className={`bd ${STORE_STATUS_BD[r.status] ?? ""}`}>{STORE_STATUS_KO[r.status] ?? r.status}</span></td>
                  <td>{r.ownerName || "—"}<div className="fine">{r.phoneMasked}</div></td>
                  <td>{r.bankName}<div className="fine" translate="no">{r.bankAccountMasked}</div></td>
                  <td translate="no">{r.bizRegNoMasked || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {next && <button className="mini" style={{ marginTop: 12 }} onClick={() => load(next)}>더 보기</button>}
      <p className="fine">계좌·사업자등록번호는 목록에서 일부만 보입니다. 매장을 열면 전체가 보이고, 열람 기록이 남습니다.</p>
    </>
  );
}
