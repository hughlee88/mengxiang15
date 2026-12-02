"use client";

import { useCallback, useEffect, useState } from "react";
import { formatWon } from "@/lib/money";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { fmtDateTime } from "./labels";

interface SplitRow { partyTypeId: string; partyCode: string | null; partyNameKo: string | null; mode: "PCT" | "FIXED"; valueBp: number | null; amountWon: number | null; accountKind?: string | null; accountId?: string | null }
interface Version {
  id: string; version: number; effectiveFrom: string; reason: string; createdAt: string; changedBy?: string | null;
  rows: SplitRow[]; supplierRemainder: { pctBp: number; fixedTotal: number | null; amountAtPrice: number | null; exceedsPrice: boolean }; warnings: string[];
}
interface Overview { price: number | null; warnings: string[]; current: Version | null; versions?: Version[] }
interface PartyType { id: string; code: string; nameKo: string; resolver: string; active: boolean }
interface EditRow { partyTypeId: string; mode: "PCT" | "FIXED"; value: string; accountKind: string; accountId: string }

const pct = (bp: number | null) => (bp === null ? "" : `${(bp / 100).toFixed(bp % 100 ? 2 : 0)}%`);
const ACCOUNT_KIND_KO: Record<string, string> = { OFFICE: "중개사무소", STORE: "QR 매장", USER: "사용자", AGENCY: "여행사", PARTNER: "제휴 상점" };
export const FEE_WARN_KO: Record<string, string> = {
  FEE_SPLIT_EXCEEDS_PRICE: "현재 판매가 기준으로 배분 합계(비율 적용액 + 정액)가 판매가를 넘습니다. 배분 표를 고치거나 가격을 확인하세요.",
  TEMPLATE_FIXED_EXCEEDS_PRICE: "기본 템플릿의 정액 배분이 판매가를 넘습니다. 배분 표를 확인하세요.",
};

/** "12.5" → 1250 bp (max 2 decimals) */
function toBp(v: string): number | null {
  const s = v.trim().replace(/%$/, "");
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const [a, b = ""] = s.split(".");
  return Number(a) * 100 + Number((b + "00").slice(0, 2));
}

/**
 * 수수료 배분 (HANDOFF 3.6 B): ADMIN edits a new version (rows: party type × % or 원, reason required); suppliers read the
 * current version only. The supplier's share is the remainder (not a row).
 */
export function FeeSplitPanel({ url, canWrite }: { url: string; canWrite: boolean }) {
  const [ov, setOv] = useState<Overview | null>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  const [parties, setParties] = useState<PartyType[]>([]);
  const [edit, setEdit] = useState<EditRow[] | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setOv(await api<Overview>(url));
    } catch (e) {
      setLoadErr(e);
    }
  }, [url]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
    if (canWrite) api<{ items: PartyType[] }>("/api/admin/party-types?active=1").then((d) => setParties(d.items), () => {});
  }, [load, canWrite]);

  const usable = parties.filter((p) => p.resolver !== "PRODUCT_SUPPLIER");
  const resolverOf = (id: string) => parties.find((p) => p.id === id)?.resolver;

  function startEdit() {
    setOk(null);
    setErr(null);
    setReason("");
    setEdit(
      (ov?.current?.rows ?? []).map((r) => ({
        partyTypeId: r.partyTypeId, mode: r.mode, value: r.mode === "PCT" ? String((r.valueBp ?? 0) / 100) : String(r.amountWon ?? ""),
        accountKind: r.accountKind ?? "", accountId: r.accountId ?? "",
      })),
    );
  }

  async function save() {
    if (!edit) return;
    setErr(null);
    if (!reason.trim()) return setErr(new Error("변경 사유를 입력하세요."));
    const rows: Record<string, unknown>[] = [];
    for (const [i, r] of edit.entries()) {
      if (!r.partyTypeId) return setErr(new Error(`${i + 1}번째 행: 당사자 유형을 고르세요.`));
      const base: Record<string, unknown> = { partyTypeId: r.partyTypeId, mode: r.mode };
      if (r.mode === "PCT") {
        const bp = toBp(r.value);
        if (bp === null || bp > 10000) return setErr(new Error(`${i + 1}번째 행: 비율은 0~100(%) 사이, 소수점 2자리까지 입력하세요.`));
        base.valueBp = bp;
      } else {
        const v = r.value.replace(/[,\s]/g, "");
        if (!/^\d{1,12}$/.test(v)) return setErr(new Error(`${i + 1}번째 행: 정액은 원 단위 숫자로 입력하세요.`));
        base.amountWon = Number(v);
      }
      if (resolverOf(r.partyTypeId) === "MANUAL") {
        if (!r.accountKind || !r.accountId.trim()) return setErr(new Error(`${i + 1}번째 행: 이 당사자 유형은 대상 계정(종류·ID)이 필요합니다.`));
        base.accountKind = r.accountKind;
        base.accountId = r.accountId.trim();
      }
      rows.push(base);
    }
    setBusy(true);
    try {
      const v = await api<Version>(url, { method: "PUT", json: { rows, reason: reason.trim() } });
      setOk(`배분 표 버전 ${v.version}을 저장했습니다.`);
      setEdit(null);
      await load();
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
  }

  const cur = ov?.current ?? null;
  return (
    <section className="asec" aria-labelledby="c-fee">
      <h2 id="c-fee">수수료 배분 <span className="lock">{canWrite ? "운영자만 수정" : "보기 전용 · 운영자가 정합니다"}</span></h2>
      <ErrorBox error={loadErr} />
      {!ov && !loadErr && <div className="fine" role="status">불러오는 중…</div>}
      {ov && (
        <>
          {ov.warnings.map((w) => <div key={w} className="missing" role="alert">{FEE_WARN_KO[w] ?? w}</div>)}
          <p className="fine" style={{ marginTop: 0 }}>
            판매가 {ov.price !== null ? formatWon(ov.price) : "미입력"} · 비율은 매출 대비(부가세 별도). 판매자·여행사·광고주 몫은 나머지로 자동 계산됩니다.
          </p>
          {cur ? (
            <>
              <div className="tblwrap">
                <table className="tbl">
                  <caption className="sr-only">현재 수수료 배분 (버전 {cur.version})</caption>
                  <thead><tr><th scope="col">당사자</th><th scope="col">방식</th><th scope="col">값</th>{canWrite && <th scope="col">대상 계정</th>}</tr></thead>
                  <tbody>
                    {cur.rows.map((r, i) => (
                      <tr key={i}>
                        <td>{r.partyNameKo ?? r.partyCode}</td>
                        <td>{r.mode === "PCT" ? "매출 대비 %" : "정액(원)"}</td>
                        <td className="money">{r.mode === "PCT" ? pct(r.valueBp) : formatWon(r.amountWon)}</td>
                        {canWrite && <td className="fine">{r.accountKind ? `${ACCOUNT_KIND_KO[r.accountKind] ?? r.accountKind} ${r.accountId}` : "—"}</td>}
                      </tr>
                    ))}
                    <tr>
                      <td><b>공급자 몫 (나머지)</b></td>
                      <td>자동</td>
                      <td className="money">
                        {pct(cur.supplierRemainder.pctBp)}
                        {cur.supplierRemainder.fixedTotal ? ` − ${formatWon(cur.supplierRemainder.fixedTotal)}` : ""}
                        {cur.supplierRemainder.amountAtPrice !== null ? ` ≈ ${formatWon(cur.supplierRemainder.amountAtPrice)}` : ""}
                      </td>
                      {canWrite && <td />}
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="fine">버전 {cur.version} · 적용 {fmtDateTime(cur.effectiveFrom)} · 사유: {cur.reason}</p>
            </>
          ) : (
            <p className="fine">배분 표가 아직 없습니다.</p>
          )}
          {canWrite && !edit && <button className="mini pri" onClick={startEdit}>배분 표 수정 (새 버전)</button>}
          {canWrite && edit && (
            <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
              {edit.map((r, i) => (
                <div key={i} className="grid2" role="group" aria-label={`${i + 1}번째 행`} style={{ alignItems: "end", borderBottom: "1px solid var(--line)", paddingBottom: 8 }}>
                  <label>
                    당사자 유형
                    <select value={r.partyTypeId} onChange={(e) => setEdit(edit.map((x, k) => (k === i ? { ...x, partyTypeId: e.target.value } : x)))}>
                      <option value="">선택</option>
                      {usable.map((p) => <option key={p.id} value={p.id}>{p.nameKo}</option>)}
                    </select>
                  </label>
                  <label>
                    방식
                    <select value={r.mode} onChange={(e) => setEdit(edit.map((x, k) => (k === i ? { ...x, mode: e.target.value as "PCT" | "FIXED", value: "" } : x)))}>
                      <option value="PCT">매출 대비 % (부가세 별도)</option>
                      <option value="FIXED">정액 (원)</option>
                    </select>
                  </label>
                  <label>
                    {r.mode === "PCT" ? "비율 (%)" : "금액 (원)"}
                    <input inputMode="decimal" value={r.value} onChange={(e) => setEdit(edit.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)))} />
                  </label>
                  {resolverOf(r.partyTypeId) === "MANUAL" && (
                    <>
                      <label>
                        대상 계정 종류
                        <select value={r.accountKind} onChange={(e) => setEdit(edit.map((x, k) => (k === i ? { ...x, accountKind: e.target.value } : x)))}>
                          <option value="">선택</option>
                          {Object.entries(ACCOUNT_KIND_KO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                        </select>
                      </label>
                      <label>
                        대상 계정 ID
                        <input value={r.accountId} maxLength={40} onChange={(e) => setEdit(edit.map((x, k) => (k === i ? { ...x, accountId: e.target.value } : x)))} />
                      </label>
                    </>
                  )}
                  <button className="mini" onClick={() => setEdit(edit.filter((_, k) => k !== i))} aria-label={`${i + 1}번째 행 삭제`}>행 삭제</button>
                </div>
              ))}
              <div className="acts-row">
                <button className="mini" onClick={() => setEdit([...edit, { partyTypeId: "", mode: "PCT", value: "", accountKind: "", accountId: "" }])}>＋ 행 추가</button>
              </div>
              <label>
                변경 사유 *
                <input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="예: 판매자와 협의해 플랫폼 수수료 8%로 조정" />
              </label>
              <div className="acts-row">
                <button className="mini pri" disabled={busy} onClick={save}>{busy ? "저장 중…" : "새 버전으로 저장"}</button>
                <button className="mini" onClick={() => setEdit(null)}>취소</button>
              </div>
              <p className="fine">저장하면 새 버전이 생기고, 이미 생긴 주문·정산에는 그때의 배분이 그대로 남습니다.</p>
            </div>
          )}
          {ok && <p className="msg-ok" role="status">{ok}</p>}
          <ErrorBox error={err} />
          {canWrite && ov.versions && ov.versions.length > 1 && (
            <details style={{ marginTop: 10 }}>
              <summary style={{ minHeight: 44, display: "flex", alignItems: "center", cursor: "pointer" }}>이전 버전 {ov.versions.length - 1}개</summary>
              <ul className="hist">
                {ov.versions.slice(1).map((v) => (
                  <li key={v.id}>
                    v{v.version} · {fmtDateTime(v.createdAt)} · {v.rows.map((r) => `${r.partyNameKo ?? r.partyCode} ${r.mode === "PCT" ? pct(r.valueBp) : formatWon(r.amountWon)}`).join(", ") || "행 없음"} · {v.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}
