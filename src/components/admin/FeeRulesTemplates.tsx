"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import type { PartyType } from "./PartyTypesPanel";
import { ACCOUNT_KIND_KO, bpToInput, digitsOnly, fmtKst, parsePct, pctBp, withCommas, won } from "./SettlementCommon";

type Category = "SHOP" | "TRAVEL" | "AD";
const CAT_KO: Record<Category, string> = { SHOP: "쇼핑", TRAVEL: "여행상품", AD: "광고" };

interface Row { partyTypeId: string; partyCode: string | null; partyNameKo: string | null; mode: "PCT" | "FIXED"; valueBp: number | null; amountWon: number | null; accountKind?: string | null; accountId?: string | null }
interface Template { id: string; version: number; effectiveFrom: string; reason: string; createdAt: string; rows: Row[]; supplierRemainder: { pctBp: number; fixedTotal: number | null } }
interface Overview { category: Category; current: Template | null; versions: { id: string; version: number; effectiveFrom: string; reason: string; createdAt: string }[] }
interface EditRow { partyTypeId: string; mode: "PCT" | "FIXED"; value: string; accountKind: string; accountId: string }

/** 쇼핑·여행·광고 기본 수수료 템플릿 (새 상품 등록 때 미리 채워지는 배분 표). ADMIN reads / edits (new version). */
export function FeeRulesTemplates() {
  const [parties, setParties] = useState<PartyType[]>([]);
  useEffect(() => {
    api<{ items: PartyType[] }>("/api/admin/party-types?active=1").then((d) => setParties(d.items), () => {});
  }, []);
  return (
    <>
      <p className="fine" style={{ margin: "0 0 10px" }}>새 상품을 등록할 때 이 표가 미리 채워집니다. 이미 등록된 상품의 배분은 바뀌지 않습니다(상품 화면에서 건별 수정). 판매자·여행사·광고주 몫은 나머지로 자동 계산됩니다.</p>
      {(["SHOP", "TRAVEL", "AD"] as const).map((c) => <TemplateCard key={c} category={c} parties={parties} />)}
    </>
  );
}

function TemplateCard({ category, parties }: { category: Category; parties: PartyType[] }) {
  const url = `/api/admin/fee-templates/${category}`;
  const [ov, setOv] = useState<Overview | null>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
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
  }, [load]);

  const usable = parties.filter((p) => p.resolver !== "PRODUCT_SUPPLIER");
  const resolverOf = (id: string) => parties.find((p) => p.id === id)?.resolver;
  const cur = ov?.current ?? null;

  async function save() {
    if (!edit) return;
    setErr(null);
    try {
      if (!reason.trim()) throw new Error("변경 사유를 입력하세요.");
      const rows = edit.map((r, i) => {
        if (!r.partyTypeId) throw new Error(`${i + 1}번째 행: 당사자 유형을 고르세요.`);
        const base: Record<string, unknown> = { partyTypeId: r.partyTypeId, mode: r.mode };
        if (r.mode === "PCT") {
          const bp = parsePct(r.value);
          if (bp === null) throw new Error(`${i + 1}번째 행: 비율은 0~100(%), 소수점 2자리까지 입력하세요.`);
          base.valueBp = bp;
        } else {
          if (!r.value) throw new Error(`${i + 1}번째 행: 정액을 원 단위로 입력하세요.`);
          base.amountWon = Number(r.value);
        }
        if (resolverOf(r.partyTypeId) === "MANUAL") {
          if (!r.accountKind || !r.accountId.trim()) throw new Error(`${i + 1}번째 행: 이 당사자 유형은 대상 계정(종류·ID)이 필요합니다.`);
          base.accountKind = r.accountKind;
          base.accountId = r.accountId.trim();
        }
        return base;
      });
      const pctSum = rows.reduce((a, r) => a + ((r.valueBp as number | undefined) ?? 0), 0);
      if (pctSum > 10000) throw new Error(`비율 합계가 ${pctBp(pctSum)}입니다. 100%를 넘을 수 없습니다.`);
      setBusy(true);
      const v = await api<Template>(url, { method: "PUT", json: { rows, reason: reason.trim() } });
      setOk(`${CAT_KO[category]} 기본 템플릿 버전 ${v.version}을 저장했습니다.`);
      setEdit(null);
      await load();
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
  }

  return (
    <section className="asec" aria-labelledby={`t-${category}`}>
      <h2 id={`t-${category}`}>{CAT_KO[category]} 기본 수수료 <span className="lock">운영자만 수정</span></h2>
      <ErrorBox error={loadErr} />
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      {ov && !edit && (
        <>
          {cur ? (
            <>
              <div className="tblwrap">
                <table className="tbl">
                  <caption className="sr-only">{CAT_KO[category]} 기본 템플릿 버전 {cur.version}</caption>
                  <thead><tr><th scope="col">당사자</th><th scope="col">방식</th><th scope="col">값</th><th scope="col">대상 계정</th></tr></thead>
                  <tbody>
                    {cur.rows.length === 0 && <tr><td colSpan={4} className="fine">행 없음 (비워 둠)</td></tr>}
                    {cur.rows.map((r, i) => (
                      <tr key={i}>
                        <td>{r.partyNameKo ?? r.partyCode}</td>
                        <td>{r.mode === "PCT" ? "매출 대비 % (부가세 별도)" : "정액 (원)"}</td>
                        <td className="money">{r.mode === "PCT" ? pctBp(r.valueBp) : won(r.amountWon)}</td>
                        <td className="fine">{r.accountKind ? `${ACCOUNT_KIND_KO[r.accountKind] ?? r.accountKind} ${r.accountId}` : "—"}</td>
                      </tr>
                    ))}
                    <tr>
                      <td><b>공급자 몫 (나머지)</b></td>
                      <td>자동</td>
                      <td className="money">{pctBp(cur.supplierRemainder.pctBp)}{cur.supplierRemainder.fixedTotal ? ` − ${won(cur.supplierRemainder.fixedTotal)}` : ""}</td>
                      <td />
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="fine">버전 {cur.version} · 적용 {fmtKst(cur.effectiveFrom)} · 사유: {cur.reason}</p>
            </>
          ) : (
            <p className="fine">템플릿이 아직 없습니다 (비워 둠).</p>
          )}
          <button
            className="mini pri"
            onClick={() => {
              setOk(null);
              setErr(null);
              setReason("");
              setEdit((cur?.rows ?? []).map((r) => ({ partyTypeId: r.partyTypeId, mode: r.mode, value: r.mode === "PCT" ? bpToInput(r.valueBp) : String(r.amountWon ?? ""), accountKind: r.accountKind ?? "", accountId: r.accountId ?? "" })));
            }}
          >
            템플릿 수정 (새 버전)
          </button>
          {ov.versions.length > 1 && (
            <details style={{ marginTop: 8 }}>
              <summary className="rs-summary">이전 버전 {ov.versions.length - 1}개</summary>
              <ul className="hist">{ov.versions.slice(1).map((v) => <li key={v.id}>v{v.version} · {fmtKst(v.createdAt)} · {v.reason}</li>)}</ul>
            </details>
          )}
        </>
      )}
      {edit && (
        <div style={{ display: "grid", gap: 8 }}>
          {edit.map((r, i) => (
            <fieldset key={i} className="rs-row">
              <legend>{i + 1}번째 행</legend>
              <label>당사자 유형
                <select value={r.partyTypeId} onChange={(e) => setEdit(edit.map((x, k) => (k === i ? { ...x, partyTypeId: e.target.value } : x)))}>
                  <option value="">선택</option>
                  {usable.map((p) => <option key={p.id} value={p.id}>{p.nameKo}</option>)}
                </select>
              </label>
              <label>방식
                <select value={r.mode} onChange={(e) => setEdit(edit.map((x, k) => (k === i ? { ...x, mode: e.target.value as EditRow["mode"], value: "" } : x)))}>
                  <option value="PCT">매출 대비 % (부가세 별도)</option>
                  <option value="FIXED">정액 (원)</option>
                </select>
              </label>
              <label>{r.mode === "PCT" ? "비율 (%)" : "금액 (원)"}
                {r.mode === "PCT" ? (
                  <input inputMode="decimal" value={r.value} onChange={(e) => setEdit(edit.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)))} />
                ) : (
                  <input inputMode="numeric" className="money" value={withCommas(r.value)} onChange={(e) => setEdit(edit.map((x, k) => (k === i ? { ...x, value: digitsOnly(e.target.value) } : x)))} />
                )}
              </label>
              {resolverOf(r.partyTypeId) === "MANUAL" && (
                <>
                  <label>대상 계정 종류
                    <select value={r.accountKind} onChange={(e) => setEdit(edit.map((x, k) => (k === i ? { ...x, accountKind: e.target.value } : x)))}>
                      <option value="">선택</option>
                      {Object.entries(ACCOUNT_KIND_KO).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </label>
                  <label>대상 계정 ID<input value={r.accountId} maxLength={40} onChange={(e) => setEdit(edit.map((x, k) => (k === i ? { ...x, accountId: e.target.value } : x)))} /></label>
                </>
              )}
              <button type="button" className="mini" onClick={() => setEdit(edit.filter((_, k) => k !== i))} aria-label={`${i + 1}번째 행 삭제`}>행 삭제</button>
            </fieldset>
          ))}
          <div className="acts-row"><button type="button" className="mini" onClick={() => setEdit([...edit, { partyTypeId: "", mode: "PCT", value: "", accountKind: "", accountId: "" }])}>＋ 행 추가</button></div>
          <label>변경 사유 *<input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="예: 여행상품 플랫폼 수수료 8%로 조정" /></label>
          <div className="acts-row">
            <button className="mini pri" disabled={busy} onClick={save}>{busy ? "저장 중…" : "새 버전으로 저장"}</button>
            <button className="mini" disabled={busy} onClick={() => setEdit(null)}>취소</button>
          </div>
        </div>
      )}
      <ErrorBox error={err} />
    </section>
  );
}
