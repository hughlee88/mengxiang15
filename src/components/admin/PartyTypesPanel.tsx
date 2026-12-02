"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { RESOLVER_KO, fmtKst } from "./SettlementCommon";

export interface PartyType { id: string; code: string; nameKo: string; resolver: string; active: boolean; sort: number; vatOnFee: boolean; createdAt: string; updatedAt: string }

const WARN_KO: Record<string, string> = {
  PARTY_TYPE_IN_CURRENT_RULES: "이 유형은 지금 적용 중인 배분 규칙에 들어 있습니다. 새 계약에 쓰지 않으려면 '배분 규칙'에서 이 행을 빼고 새 버전을 만드세요.",
};

/** 당사자 유형: list / add / rename / (de)activate. code and resolver are fixed once created. ADMIN */
export function PartyTypesPanel({ onChanged }: { onChanged?: () => void }) {
  const [items, setItems] = useState<PartyType[] | null>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  const [err, setErr] = useState<unknown>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ code: "", nameKo: "", resolver: "MANUAL", sort: "", vatOnFee: false });
  const [rename, setRename] = useState<{ id: string; name: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await api<{ items: PartyType[] }>("/api/admin/party-types")).items);
    } catch (e) {
      setLoadErr(e);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
  }, [load]);

  async function run(fn: () => Promise<string>) {
    setErr(null);
    setMsg(null);
    setBusy(true);
    try {
      setMsg(await fn());
      await load();
      onChanged?.();
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
  }

  const add = () =>
    run(async () => {
      const code = form.code.trim().toUpperCase();
      if (!/^[A-Z][A-Z0-9_]{1,39}$/.test(code)) throw new Error("코드는 영문 대문자로 시작하는 대문자·숫자·_ 2~40자입니다. 예: TRAVEL_AGENT");
      if (!form.nameKo.trim()) throw new Error("이름을 입력하세요.");
      const sort = form.sort ? Number(form.sort) : undefined;
      await api("/api/admin/party-types", { method: "POST", json: { code, nameKo: form.nameKo.trim(), resolver: form.resolver, ...(sort !== undefined ? { sort } : {}), vatOnFee: form.vatOnFee } });
      setForm({ code: "", nameKo: "", resolver: "MANUAL", sort: "", vatOnFee: false });
      return `당사자 유형 ${code}를 추가했습니다.`;
    });

  const patch = (p: PartyType, body: Record<string, unknown>, done: string) =>
    run(async () => {
      const r = await api<{ item: PartyType; warnings: string[] }>(`/api/admin/party-types/${encodeURIComponent(p.id)}`, { method: "PATCH", json: body });
      return [done, ...r.warnings.map((w) => WARN_KO[w] ?? w)].join(" ");
    });

  return (
    <section className="asec" aria-labelledby="p-h">
      <h2 id="p-h">관계 당사자 유형 <span className="lock">코드·지급 계정 방식은 만든 뒤 바꿀 수 없음</span></h2>
      <ErrorBox error={loadErr} />
      {msg && <p className="msg-ok" role="status">{msg}</p>}
      <ErrorBox error={err} />
      {items && (
        <div className="tblwrap">
          <table className="tbl">
            <caption className="sr-only">당사자 유형 목록</caption>
            <thead><tr><th scope="col">코드</th><th scope="col">이름</th><th scope="col">받는 계정</th><th scope="col">상태</th><th scope="col">순서</th><th scope="col"><span className="sr-only">작업</span></th></tr></thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.id}>
                  <td translate="no"><code>{p.code}</code></td>
                  <td>
                    {rename?.id === p.id ? (
                      <span className="acts-row">
                        <label><span className="sr-only">{p.code} 새 이름</span><input value={rename.name} maxLength={40} onChange={(e) => setRename({ id: p.id, name: e.target.value })} /></label>
                        <button className="mini sm pri" disabled={busy || !rename.name.trim()} onClick={() => { void patch(p, { nameKo: rename.name.trim() }, "이름을 바꿨습니다."); setRename(null); }}>저장</button>
                        <button className="mini sm" onClick={() => setRename(null)}>취소</button>
                      </span>
                    ) : (
                      <>{p.nameKo}{p.vatOnFee ? <span className="fine"> · 수수료 부가세 별도</span> : null}</>
                    )}
                  </td>
                  <td>{RESOLVER_KO[p.resolver] ?? p.resolver}</td>
                  <td>{p.active ? <span className="bd approved">사용</span> : <span className="bd hidden">비활성</span>}</td>
                  <td className="money">{p.sort}</td>
                  <td>
                    <span className="acts-row">
                      {rename?.id !== p.id && <button className="mini sm" onClick={() => setRename({ id: p.id, name: p.nameKo })} aria-label={`${p.nameKo} 이름 바꾸기`}>이름</button>}
                      <button
                        className="mini sm"
                        disabled={busy}
                        onClick={() => patch(p, { active: !p.active }, p.active ? `${p.nameKo}을(를) 비활성화했습니다.` : `${p.nameKo}을(를) 다시 사용합니다.`)}
                        aria-label={`${p.nameKo} ${p.active ? "비활성화" : "다시 사용"}`}
                      >
                        {p.active ? "비활성화" : "다시 사용"}
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="fine">비활성화한 유형은 새 규칙·상품 배분에 쓸 수 없고, 이미 정산된 기록에는 그대로 남습니다. 마지막 변경 {items?.length ? fmtKst(items.map((p) => p.updatedAt).sort().at(-1)) : "—"}</p>

      <h3>새 유형 추가</h3>
      <div className="grid2">
        <label>코드 * <span className="fine">(영문 대문자·숫자·_)</span><input value={form.code} maxLength={40} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} placeholder="예: TRAVEL_AGENT" translate="no" /></label>
        <label>이름 *<input value={form.nameKo} maxLength={40} onChange={(e) => setForm({ ...form, nameKo: e.target.value })} placeholder="예: 여행사" /></label>
        <label>받는 계정 정하는 방식 *
          <select value={form.resolver} onChange={(e) => setForm({ ...form, resolver: e.target.value })}>
            {Object.entries(RESOLVER_KO).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
          </select>
        </label>
        <label>표시 순서 (선택)<input inputMode="numeric" value={form.sort} onChange={(e) => setForm({ ...form, sort: e.target.value.replace(/\D/g, "").slice(0, 6) })} /></label>
        <label className="chkrow"><input type="checkbox" checked={form.vatOnFee} onChange={(e) => setForm({ ...form, vatOnFee: e.target.checked })} /> 쇼핑·여행 수수료에 부가세 별도 부과</label>
      </div>
      <div className="acts-row" style={{ marginTop: 8 }}>
        <button className="mini pri" disabled={busy} onClick={add}>추가</button>
      </div>
      <p className="fine">&lsquo;건별 지정 계정&rsquo; 방식은 배분 행마다 받을 계정을 직접 고릅니다(예: 추천인, 지역 파트너).</p>
    </section>
  );
}
