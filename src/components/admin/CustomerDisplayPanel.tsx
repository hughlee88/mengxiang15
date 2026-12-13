"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { fmtKst } from "./SettlementCommon";

const KEY = "display.krwPerCny";
interface Hist { value: unknown; effectiveFrom: string; reason: string | null }

/**
 * 설정 > 고객 화면 표시 (ADMIN, owner decision 2026-12-13): reference exchange rate for the "约 ¥… (参考)" line under won prices
 * on customer detail pages. 0 = not shown. Saved as a new settings version (history kept, audited server-side).
 */
export function CustomerDisplayPanel() {
  const [cur, setCur] = useState<Hist | null>(null);
  const [val, setVal] = useState("");
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const now = Date.now();
      const h = (await api<{ history: Hist[] }>(`/api/admin/settings/${KEY}`)).history.find((x) => new Date(x.effectiveFrom).getTime() <= now) ?? null;
      setCur(h);
      setVal(h ? String(h.value) : "0");
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
  }, [load]);

  const n = /^\d{1,5}$/.test(val.trim()) ? Number(val.trim()) : NaN;
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!Number.isInteger(n) || n < 0 || n > 10000) return;
    const msg = n === 0 ? "고객 화면의 위안(¥) 참고 가격을 끌까요?" : `1위안 = ${n.toLocaleString("ko-KR")}원으로 저장할까요?\n고객 화면 가격 아래에 '约 ¥…（按参考汇率）'가 표시됩니다.`;
    if (!window.confirm(msg)) return;
    setBusy(true);
    setOk(null);
    try {
      await api(`/api/admin/settings/${KEY}`, { method: "PUT", json: { value: n, reason: "설정 > 고객 화면 표시에서 참고 환율 변경" } });
      setOk(n === 0 ? "위안 참고 가격을 껐습니다." : "저장했습니다. 고객 화면에 바로 반영됩니다.");
      await load();
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  }

  const sample = Number.isInteger(n) && n > 0 ? Math.round(1_500_000 / n).toLocaleString("ko-KR") : null;
  return (
    <section className="asec" aria-labelledby="cd-h">
      <h2 id="cd-h">고객 화면 표시</h2>
      <form onSubmit={save} className="filters" style={{ alignItems: "end" }}>
        <label>
          참고 환율: 1위안(¥) =
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <input inputMode="numeric" value={val} onChange={(e) => setVal(e.target.value)} maxLength={5} style={{ width: 110 }} aria-describedby="cd-help" />원
          </span>
        </label>
        <button className="mini pri" type="submit" disabled={busy || !Number.isInteger(n) || (cur !== null && String(cur.value) === String(n))}>저장</button>
      </form>
      <p id="cd-help" className="fine">
        매물·쇼핑·여행 상세 화면의 원화 가격 아래에 위안 참고 금액을 보여 줍니다. 0이면 표시하지 않습니다. 환율이 바뀌면 직접 고쳐 주세요(자동으로 바뀌지 않습니다).
        {sample && <> 예: 150만 원 → 约 ¥{sample}</>}
      </p>
      {cur && <p className="fine">지금 값: {String(cur.value) === "0" ? "표시 안 함" : `1위안 = ${Number(cur.value).toLocaleString("ko-KR")}원`} · {fmtKst(cur.effectiveFrom)}부터</p>}
      <p className="fine">문의 직후 고객에게 보여 주는 공식 위챗 ID는 &lsquo;사업자 정보&rsquo; 탭의 &lsquo;고객센터 위챗 ID&rsquo;를 씁니다.</p>
      {ok && <p className="rs-note" role="status">{ok}</p>}
      <ErrorBox error={err} />
    </section>
  );
}
