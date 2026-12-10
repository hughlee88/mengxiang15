"use client";

import { WarnText, warnsText } from "./warnings";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { FeatureFlagsPanel } from "./FeatureFlagsPanel";
import { BusinessInfoPanel, type FooterLabelsByLang } from "./BusinessInfoPanel";
import { FeeRulesTemplates } from "./FeeRulesTemplates";
import { PartyTypesPanel, type PartyType } from "./PartyTypesPanel";
import { CLASS_KO, DEAL_KO, RsTabs, SIDE_KO, bpToInput, digitsOnly, fmtKst, parsePct, pctBp, withCommas, won } from "./SettlementCommon";

// ───────────────────────────── API shapes (GET /api/admin/fee-rules) ─────────────────────────────

interface Bracket { id: string; propertyClass: string; dealKind: string; minAmount: number; maxAmount: number | null; rateBp: number; capAmount: number | null; negotiable: boolean; note: string | null }
interface SplitRule { dealKind: string; payerSide: string; partyTypeId: string; ratioBp: number }
interface Version {
  id: string; version: number; status: "DRAFT" | "ACTIVE"; effectiveFrom: string | null; changedBy: string | null; reason: string; createdAt: string;
  activatedAt: string | null;
  brackets: Bracket[];
  rentFormula: { monthlyMultiplier: number; fallbackMultiplier: number; fallbackThreshold: number; annualRentDivisor: number };
  officetelMaxAreaM2: number | null;
  note: string | null;
  splits: SplitRule[];
  rounding: { mode: "FLOOR" | "ROUND" | "CEIL"; unit: number };
  remainderPartyTypeId: string;
  unresolvedShareTo: "REMAINDER_PARTY" | "HOLD";
  saleRules: unknown;
  warnings: string[];
}
interface Header { id: string; version: number; status: "DRAFT" | "ACTIVE"; effectiveFrom: string | null; changedBy: string | null; reason: string; createdAt: string; activatedAt: string | null }
interface Overview { current: Version | null; versions: Header[]; drafts: number[]; partyTypes: PartyType[] }

const CLASSES = ["HOUSING", "OFFICETEL", "OTHER"] as const;
const DEALS = ["LEASE", "SALE"] as const;
const GROUPS: { dealKind: "LEASE" | "SALE"; payerSide: string }[] = [
  { dealKind: "LEASE", payerSide: "TENANT" },
  { dealKind: "LEASE", payerSide: "LANDLORD" },
  { dealKind: "SALE", payerSide: "BUYER" },
  { dealKind: "SALE", payerSide: "SELLER" },
];
const ROUNDING_KO: Record<string, string> = { FLOOR: "절사(버림)", ROUND: "반올림", CEIL: "올림" };
const UNRESOLVED_KO: Record<string, string> = {
  REMAINDER_PARTY: "나머지 귀속 당사자(플랫폼)가 가져감",
  HOLD: "보류 — 운영자가 받을 계정을 지정할 때까지 지급하지 않음",
};

/** datetime-local value (Korea time) → ISO, or "" when empty; throws Error when in the past */
function effectiveIso(v: string): string | undefined {
  if (!v) return undefined;
  const d = new Date(`${v}:00+09:00`);
  if (Number.isNaN(d.getTime())) throw new Error("적용 시작 일시가 올바르지 않습니다.");
  if (d.getTime() < Date.now() - 60_000) throw new Error("적용 시작 일시는 지금 이후여야 합니다(소급 적용 불가). 비워 두면 즉시 적용됩니다.");
  return d.toISOString();
}

function saleMissing(v: Version | null) {
  return !!v && !v.splits.some((s) => s.dealKind === "SALE");
}

/** /admin/settings — ADMIN: 중개보수 요율표 · 배분 규칙 · 당사자 유형 · 쇼핑·여행·광고 기본 템플릿 */
export function FeeRulesSettings({ footerLabels }: { footerLabels: FooterLabelsByLang }) {
  const [tab, setTab] = useState<"rates" | "splits" | "parties" | "templates" | "flags" | "business">("rates");
  const [ov, setOv] = useState<Overview | null>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  const load = useCallback(async () => {
    try {
      setOv(await api<Overview>("/api/admin/fee-rules"));
      setLoadErr(null);
    } catch (e) {
      setLoadErr(e);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
  }, [load]);

  const cur = ov?.current ?? null;
  return (
    <>
      <h1 style={{ fontSize: 20, margin: "0 0 10px" }}>설정 · 수익 배분</h1>
      <ErrorBox error={loadErr} />
      {saleMissing(cur) && (
        <div className="rs-banner" role="alert">
          <b>매매 배분 미설정</b>
          <span>매매 계약의 중개보수를 누구에게 얼마나 나눌지 아직 정하지 않았습니다. 그동안 확인된 매매 계약은 &lsquo;규칙 미설정&rsquo;으로 지급되지 않습니다.</span>
          {tab !== "splits" && <button className="mini pri" onClick={() => setTab("splits")}>매매 배분 입력하기</button>}
        </div>
      )}
      <RsTabs
        label="설정 항목"
        value={tab}
        onChange={setTab}
        tabs={[["rates", "중개보수 요율표"], ["splits", "배분 규칙"], ["parties", "당사자 유형"], ["templates", "쇼핑·여행·광고 기본 수수료"], ["flags", "기능 켜기/끄기"], ["business", "사업자 정보"]]}
      />
      {!ov && !loadErr && <div className="empty" role="status">불러오는 중…</div>}
      {ov && tab === "rates" && <RatesTab ov={ov} reload={load} />}
      {ov && tab === "splits" && <SplitsTab ov={ov} reload={load} />}
      {tab === "parties" && <PartyTypesPanel onChanged={load} />}
      {tab === "templates" && <FeeRulesTemplates />}
      {tab === "flags" && <FeatureFlagsPanel />}
      {tab === "business" && <BusinessInfoPanel labels={footerLabels} />}
    </>
  );
}

// ───────────────────────────── (a) 요율표 ─────────────────────────────

function partyName(ov: Overview, id: string) {
  return ov.partyTypes.find((p) => p.id === id)?.nameKo ?? id;
}

function VersionMeta({ v }: { v: Version }) {
  return (
    <p className="badges" style={{ margin: "0 0 10px" }}>
      <span className="bd approved">버전 {v.version} 적용 중</span>
      <span className="bd">적용 시작 {fmtKst(v.effectiveFrom)}</span>
      <span className="bd">만든 때 {fmtKst(v.createdAt)}</span>
      <span className="bd">사유: {v.reason}</span>
    </p>
  );
}

function BracketTables({ v }: { v: Version }) {
  return (
    <div className="rs-grid">
      {DEALS.map((d) =>
        CLASSES.map((c) => {
          const rows = v.brackets.filter((b) => b.propertyClass === c && b.dealKind === d);
          return (
            <div key={`${c}-${d}`} className="tblwrap">
              <table className="tbl">
                <caption className="rs-cap">{CLASS_KO[c]} · {DEAL_KO[d]}</caption>
                <thead>
                  <tr><th scope="col">거래금액 구간</th><th scope="col">상한요율</th><th scope="col">한도액</th><th scope="col">협의</th></tr>
                </thead>
                <tbody>
                  {rows.length === 0 && <tr><td colSpan={4} className="fine">구간 없음 — 이 종류의 계약은 &lsquo;요율 구간 없음&rsquo;으로 계산됩니다.</td></tr>}
                  {rows.map((b) => (
                    <tr key={b.id}>
                      <td className="money">
                        {won(b.minAmount)} 이상 {b.maxAmount !== null ? `~ ${won(b.maxAmount)} 미만` : "(상한 없음)"}
                        {b.note && <div className="fine">{b.note}</div>}
                      </td>
                      <td className="money">{pctBp(b.rateBp)}{b.negotiable ? " 이내" : ""}</td>
                      <td className="money">{b.capAmount !== null ? won(b.capAmount) : "없음"}</td>
                      <td>{b.negotiable ? <span className="bd pending">협의</span> : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }),
      )}
    </div>
  );
}

function FormulaView({ v, ov }: { v: Version; ov: Overview }) {
  const r = v.rentFormula;
  return (
    <dl className="rs-kv">
      <dt>임대차 거래금액</dt>
      <dd>보증금 + 월세 × {r.monthlyMultiplier}. 이 값이 {won(r.fallbackThreshold)} 미만이면 보증금 + 월세 × {r.fallbackMultiplier}</dd>
      <dt>연세</dt>
      <dd>연세 ÷ {r.annualRentDivisor} 를 월세로 보고 같은 식으로 계산</dd>
      <dt>끝수 처리</dt>
      <dd>{won(v.rounding.unit)} 단위 {ROUNDING_KO[v.rounding.mode] ?? v.rounding.mode}</dd>
      <dt>나머지 귀속</dt>
      <dd>{partyName(ov, v.remainderPartyTypeId)}</dd>
      <dt>받을 계정이 없는 몫</dt>
      <dd>{UNRESOLVED_KO[v.unresolvedShareTo] ?? v.unresolvedShareTo}</dd>
      <dt>오피스텔 주거용 면적 기준</dt>
      <dd>{v.officetelMaxAreaM2 !== null ? `전용 ${v.officetelMaxAreaM2}㎡ 이하 (중개사가 계약마다 확인)` : "없음"}</dd>
      <dt>메모</dt>
      <dd className="pre">{v.note || "—"}</dd>
    </dl>
  );
}

interface EditBracket { minAmount: string; maxAmount: string; rate: string; capAmount: string; negotiable: boolean; note: string }
const toEdit = (b: Bracket): EditBracket => ({
  minAmount: String(b.minAmount), maxAmount: b.maxAmount === null ? "" : String(b.maxAmount), rate: bpToInput(b.rateBp),
  capAmount: b.capAmount === null ? "" : String(b.capAmount), negotiable: b.negotiable, note: b.note ?? "",
});

function RatesTab({ ov, reload }: { ov: Overview; reload: () => Promise<void> }) {
  const cur = ov.current;
  const [editing, setEditing] = useState(false);
  const [view, setView] = useState<Version | null>(null);
  const [viewErr, setViewErr] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);

  async function openVersion(n: number) {
    setViewErr(null);
    try {
      setView(await api<Version>(`/api/admin/fee-rules/${n}`));
    } catch (e) {
      setViewErr(e);
    }
  }

  if (!cur) return <p className="empty">적용 중인 규칙 버전이 없습니다.</p>;
  return (
    <>
      <section className="asec" aria-labelledby="r-cur">
        <h2 id="r-cur">중개보수 요율표 <span className="lock">운영자만 수정 · 바꾸면 새 버전</span></h2>
        {ov.drafts.length > 0 && (
          <div className="rs-banner" role="note">
            <b>검토 대기 초안</b>
            <span>아직 적용되지 않은 규칙 초안이 있습니다. 내용을 확인(조례 원문 대조)한 뒤 &lsquo;이 초안 적용&rsquo;을 눌러야 계약에 쓰입니다.</span>
            {ov.drafts.map((n) => <button key={n} className="mini pri" onClick={() => openVersion(n)}>초안 v{n} 보기·적용</button>)}
          </div>
        )}
        <VersionMeta v={cur} />
        {cur.warnings.map((w) => <div key={w} className="missing"><WarnText w={w} /></div>)}
        {ok && <p className="msg-ok" role="status">{ok}</p>}
        {!editing && <BracketTables v={cur} />}
        {!editing && (
          <>
            <h3>환산식 · 끝수 처리</h3>
            <FormulaView v={cur} ov={ov} />
            <div className="acts-row" style={{ marginTop: 10 }}>
              <button className="mini pri" onClick={() => { setOk(null); setEditing(true); }}>새 버전 만들기</button>
            </div>
            <p className="fine">이미 확인된 계약에는 확인 당시 규칙이 저장되어 있어, 새 버전을 만들어도 지난 계약의 정산 금액은 바뀌지 않습니다.</p>
          </>
        )}
        {editing && (
          <RatesEditor
            cur={cur}
            ov={ov}
            onCancel={() => setEditing(false)}
            onSaved={async (n, w, dr) => {
              setEditing(false);
              setOk(`${dr ? `초안 v${n}을 만들었습니다 (아직 적용 전 — 버전 이력에서 확인 후 적용).` : `버전 ${n}을 만들었습니다.`}${w.length ? ` 경고: ${warnsText(w)}` : ""}`);
              await reload();
            }}
          />
        )}
      </section>

      <section className="asec" aria-labelledby="r-hist">
        <h2 id="r-hist">버전 이력</h2>
        <div className="tblwrap">
          <table className="tbl">
            <caption className="sr-only">규칙 버전 이력</caption>
            <thead><tr><th scope="col">버전</th><th scope="col">적용 시작</th><th scope="col">만든 때</th><th scope="col">사유</th><th scope="col"><span className="sr-only">보기</span></th></tr></thead>
            <tbody>
              {ov.versions.map((h) => (
                <tr key={h.id}>
                  <td>
                    v{h.version}
                    {h.version === cur.version ? <span className="bd approved" style={{ marginLeft: 4 }}>적용 중</span> : null}
                    {h.status === "DRAFT" ? <span className="bd pending" style={{ marginLeft: 4 }}>초안</span> : null}
                  </td>
                  <td className="nw">{h.status === "DRAFT" ? "적용 전" : fmtKst(h.effectiveFrom)}</td>
                  <td className="nw">{fmtKst(h.createdAt)}</td>
                  <td>{h.reason}</td>
                  <td><button className="mini sm" onClick={() => openVersion(h.version)} aria-label={`버전 ${h.version} 내용 보기`}>보기</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ErrorBox error={viewErr} />
        {view && (
          <div className="rs-sub">
            <div className="acts-row" style={{ justifyContent: "space-between" }}>
              <h3 style={{ margin: 0 }}>버전 {view.version} 내용</h3>
              <button className="mini" onClick={() => setView(null)}>닫기</button>
            </div>
            <p className="fine">{view.status === "DRAFT" ? "초안 (적용 전)" : `적용 시작 ${fmtKst(view.effectiveFrom)}`} · 사유: {view.reason}</p>
            {view.status === "DRAFT" && (
              <DraftReview
                draft={view}
                cur={cur}
                onActivated={async (n, w) => {
                  setView(null);
                  setOk(`초안 v${n}을 적용했습니다.${w.length ? ` 경고: ${warnsText(w)}` : ""}`);
                  await reload();
                }}
              />
            )}
            <BracketTables v={view} />
            <h3>환산식 · 끝수 처리</h3>
            <FormulaView v={view} ov={ov} />
            <h3>배분 규칙</h3>
            <SplitTables v={view} ov={ov} />
          </div>
        )}
      </section>
    </>
  );
}

function RatesEditor({ cur, ov, onCancel, onSaved }: { cur: Version; ov: Overview; onCancel: () => void; onSaved: (version: number, warnings: string[], draft: boolean) => void }) {
  const initial = useMemo(() => {
    const m: Record<string, EditBracket[]> = {};
    for (const d of DEALS) for (const c of CLASSES) m[`${c}|${d}`] = cur.brackets.filter((b) => b.propertyClass === c && b.dealKind === d).map(toEdit);
    return m;
  }, [cur]);
  const [groups, setGroups] = useState(initial);
  const [groupKey, setGroupKey] = useState("HOUSING|LEASE");
  const [rf, setRf] = useState({
    monthlyMultiplier: String(cur.rentFormula.monthlyMultiplier), fallbackMultiplier: String(cur.rentFormula.fallbackMultiplier),
    fallbackThreshold: String(cur.rentFormula.fallbackThreshold), annualRentDivisor: String(cur.rentFormula.annualRentDivisor),
  });
  const [rounding, setRounding] = useState({ mode: cur.rounding.mode, unit: String(cur.rounding.unit) });
  const [unresolved, setUnresolved] = useState(cur.unresolvedShareTo);
  const [remainder, setRemainder] = useState(cur.remainderPartyTypeId);
  const [area, setArea] = useState(cur.officetelMaxAreaM2 === null ? "" : String(cur.officetelMaxAreaM2));
  const [note, setNote] = useState(cur.note ?? "");
  const [reason, setReason] = useState("");
  const [eff, setEff] = useState("");
  const [draft, setDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);

  const rows = groups[groupKey] ?? [];
  const setRows = (next: EditBracket[]) => setGroups({ ...groups, [groupKey]: next });
  const setRow = (i: number, patch: Partial<EditBracket>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const changedGroups = Object.keys(groups).filter((k) => JSON.stringify(groups[k]) !== JSON.stringify(initial[k]));

  async function save() {
    setErr(null);
    try {
      if (!reason.trim()) throw new Error("변경 사유를 입력하세요.");
      const changes: Record<string, unknown> = {};
      const bracketGroups = [];
      for (const k of changedGroups) {
        const [propertyClass, dealKind] = k.split("|");
        const label = `${CLASS_KO[propertyClass!]} · ${DEAL_KO[dealKind!]}`;
        const out = groups[k]!.map((r, i) => {
          const rateBp = parsePct(r.rate);
          if (rateBp === null) throw new Error(`${label} ${i + 1}번째 구간: 상한요율을 % 숫자로 입력하세요 (소수점 2자리까지).`);
          if (!r.minAmount) throw new Error(`${label} ${i + 1}번째 구간: 하한 금액을 입력하세요 (0원부터면 0).`);
          return {
            minAmount: Number(r.minAmount), maxAmount: r.maxAmount ? Number(r.maxAmount) : null, rateBp,
            capAmount: r.capAmount ? Number(r.capAmount) : null, negotiable: r.negotiable, note: r.note.trim() || null,
          };
        });
        bracketGroups.push({ propertyClass, dealKind, rows: out });
      }
      if (bracketGroups.length) changes.bracketGroups = bracketGroups;
      const rfNum = { monthlyMultiplier: Number(rf.monthlyMultiplier), fallbackMultiplier: Number(rf.fallbackMultiplier), fallbackThreshold: Number(rf.fallbackThreshold), annualRentDivisor: Number(rf.annualRentDivisor) };
      if (Object.values(rfNum).some((n) => !Number.isSafeInteger(n) || n < 1)) throw new Error("환산식 계수는 1 이상의 정수로 입력하세요.");
      const rfChanged = (Object.keys(rfNum) as (keyof typeof rfNum)[]).filter((k) => rfNum[k] !== cur.rentFormula[k]);
      if (rfChanged.length) changes.rentFormula = Object.fromEntries(rfChanged.map((k) => [k, rfNum[k]]));
      const unit = Number(rounding.unit);
      if (!Number.isSafeInteger(unit) || unit < 1) throw new Error("끝수 처리 단위는 1 이상의 정수(원)로 입력하세요.");
      if (rounding.mode !== cur.rounding.mode || unit !== cur.rounding.unit) changes.rounding = { mode: rounding.mode, unit };
      if (unresolved !== cur.unresolvedShareTo) changes.unresolvedShareTo = unresolved;
      if (remainder !== cur.remainderPartyTypeId) changes.remainderPartyTypeId = remainder;
      const areaNum = area ? Number(area) : null;
      if (areaNum !== null && (!Number.isSafeInteger(areaNum) || areaNum < 1)) throw new Error("오피스텔 면적 기준은 1 이상의 정수(㎡)로 입력하세요.");
      if (areaNum !== cur.officetelMaxAreaM2) changes.officetelMaxAreaM2 = areaNum;
      if ((note.trim() || null) !== (cur.note ?? null)) changes.note = note.trim() || null;
      if (!Object.keys(changes).length) throw new Error("바뀐 내용이 없습니다.");
      const effectiveFrom = draft ? undefined : effectiveIso(eff);
      setBusy(true);
      const r = await api<{ version: number; warnings: string[] }>("/api/admin/fee-rules/derive", {
        method: "POST",
        json: { from: cur.version, reason: reason.trim(), ...(effectiveFrom ? { effectiveFrom } : {}), ...(draft ? { draft: true } : {}), changes },
      });
      onSaved(r.version, r.warnings ?? [], draft);
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
  }

  const parties = ov.partyTypes.filter((p) => p.active && p.resolver !== "PRODUCT_SUPPLIER");
  return (
    <div className="rs-sub">
      <h3 style={{ marginTop: 0 }}>새 버전 만들기 (버전 {cur.version}에서 복사)</h3>
      <label htmlFor="r-group">
        요율 구간 묶음
        <select id="r-group" value={groupKey} onChange={(e) => setGroupKey(e.target.value)}>
          {DEALS.map((d) => CLASSES.map((c) => (
            <option key={`${c}|${d}`} value={`${c}|${d}`}>{CLASS_KO[c]} · {DEAL_KO[d]}{changedGroups.includes(`${c}|${d}`) ? " (수정함)" : ""}</option>
          )))}
        </select>
      </label>
      <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
        {rows.length === 0 && <p className="fine">구간이 없습니다. 아래 &lsquo;구간 추가&rsquo;로 입력하세요.</p>}
        {rows.map((r, i) => (
          <fieldset key={i} className="rs-row">
            <legend>{i + 1}번째 구간</legend>
            <label>하한 (원, 이상)<input inputMode="numeric" className="money" value={withCommas(r.minAmount)} onChange={(e) => setRow(i, { minAmount: digitsOnly(e.target.value) })} /></label>
            <label>상한 (원, 미만 · 비우면 없음)<input inputMode="numeric" className="money" value={withCommas(r.maxAmount)} onChange={(e) => setRow(i, { maxAmount: digitsOnly(e.target.value) })} /></label>
            <label>상한요율 (%)<input inputMode="decimal" value={r.rate} onChange={(e) => setRow(i, { rate: e.target.value })} placeholder="예: 0.4" /></label>
            <label>한도액 (원 · 비우면 없음)<input inputMode="numeric" className="money" value={withCommas(r.capAmount)} onChange={(e) => setRow(i, { capAmount: digitsOnly(e.target.value) })} /></label>
            <label className="chkrow"><input type="checkbox" checked={r.negotiable} onChange={(e) => setRow(i, { negotiable: e.target.checked })} /> 협의 구간 (상한요율 이내에서 합의 요율 입력)</label>
            <label>비고<input maxLength={300} value={r.note} onChange={(e) => setRow(i, { note: e.target.value })} /></label>
            <button type="button" className="mini" onClick={() => setRows(rows.filter((_, k) => k !== i))} aria-label={`${i + 1}번째 구간 삭제`}>구간 삭제</button>
          </fieldset>
        ))}
        <div className="acts-row">
          <button type="button" className="mini" onClick={() => setRows([...rows, { minAmount: rows.length ? (rows[rows.length - 1]!.maxAmount || "") : "0", maxAmount: "", rate: "", capAmount: "", negotiable: false, note: "" }])}>＋ 구간 추가</button>
          {changedGroups.includes(groupKey) && <button type="button" className="mini" onClick={() => setRows(initial[groupKey] ?? [])}>이 묶음 되돌리기</button>}
        </div>
      </div>

      <h3>환산식 · 끝수 처리</h3>
      <div className="grid2">
        <label>월세 곱하는 수<input inputMode="numeric" value={rf.monthlyMultiplier} onChange={(e) => setRf({ ...rf, monthlyMultiplier: digitsOnly(e.target.value) })} /></label>
        <label>기준 금액 미만일 때 곱하는 수<input inputMode="numeric" value={rf.fallbackMultiplier} onChange={(e) => setRf({ ...rf, fallbackMultiplier: digitsOnly(e.target.value) })} /></label>
        <label>기준 금액 (원)<input inputMode="numeric" className="money" value={withCommas(rf.fallbackThreshold)} onChange={(e) => setRf({ ...rf, fallbackThreshold: digitsOnly(e.target.value) })} /></label>
        <label>연세 나누는 수 (월 환산)<input inputMode="numeric" value={rf.annualRentDivisor} onChange={(e) => setRf({ ...rf, annualRentDivisor: digitsOnly(e.target.value) })} /></label>
        <label>끝수 처리
          <select value={rounding.mode} onChange={(e) => setRounding({ ...rounding, mode: e.target.value as Version["rounding"]["mode"] })}>
            {Object.entries(ROUNDING_KO).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
          </select>
        </label>
        <label>끝수 단위 (원)<input inputMode="numeric" value={rounding.unit} onChange={(e) => setRounding({ ...rounding, unit: digitsOnly(e.target.value) })} /></label>
        <label>나머지 귀속 당사자
          <select value={remainder} onChange={(e) => setRemainder(e.target.value)}>
            {parties.map((p) => <option key={p.id} value={p.id}>{p.nameKo}</option>)}
          </select>
        </label>
        <label>받을 계정이 없는 몫
          <select value={unresolved} onChange={(e) => setUnresolved(e.target.value as Version["unresolvedShareTo"])}>
            {Object.entries(UNRESOLVED_KO).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
          </select>
        </label>
        <label>오피스텔 주거용 면적 기준 (㎡ · 비우면 없음)<input inputMode="numeric" value={area} onChange={(e) => setArea(digitsOnly(e.target.value))} /></label>
      </div>
      <label style={{ marginTop: 8 }}>메모<textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <ChangeFooter reason={reason} setReason={setReason} eff={eff} setEff={setEff} busy={busy} onSave={save} onCancel={onCancel} draft={draft} setDraft={setDraft} />
      <ErrorBox error={err} />
    </div>
  );
}

/** what a draft changes compared with the version in force (bracket groups, split groups, other settings) */
function draftDiff(d: Version, cur: Version): string[] {
  const out: string[] = [];
  const key = (b: Bracket) => JSON.stringify([b.minAmount, b.maxAmount, b.rateBp, b.capAmount, b.negotiable]);
  for (const dk of DEALS)
    for (const c of CLASSES) {
      const a = d.brackets.filter((b) => b.propertyClass === c && b.dealKind === dk).map(key).join();
      const b = cur.brackets.filter((x) => x.propertyClass === c && x.dealKind === dk).map(key).join();
      if (a !== b) out.push(`요율표 ${CLASS_KO[c]} · ${DEAL_KO[dk]}`);
    }
  for (const g of GROUPS) {
    const f = (v: Version) => JSON.stringify(v.splits.filter((s) => s.dealKind === g.dealKind && s.payerSide === g.payerSide).map((s) => [s.partyTypeId, s.ratioBp]));
    if (f(d) !== f(cur)) out.push(`배분 규칙 ${g.dealKind === "LEASE" ? "임대" : "매매"} · ${SIDE_KO[g.payerSide]}`);
  }
  if (JSON.stringify(d.rentFormula) !== JSON.stringify(cur.rentFormula)) out.push("임대차 환산식");
  if (JSON.stringify(d.rounding) !== JSON.stringify(cur.rounding)) out.push("끝수 처리");
  if (d.remainderPartyTypeId !== cur.remainderPartyTypeId) out.push("나머지 귀속 당사자");
  if (d.unresolvedShareTo !== cur.unresolvedShareTo) out.push("받을 계정이 없는 몫");
  if (d.officetelMaxAreaM2 !== cur.officetelMaxAreaM2) out.push("오피스텔 주거용 면적 기준");
  return out;
}

/** 초안 검토·적용 (owner decision 2026-12-10): POST /api/admin/fee-rules/:version/activate */
function DraftReview({ draft, cur, onActivated }: { draft: Version; cur: Version; onActivated: (version: number, warnings: string[]) => void }) {
  const [reason, setReason] = useState("");
  const [eff, setEff] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const diff = draftDiff(draft, cur);
  async function activate() {
    setErr(null);
    try {
      if (!reason.trim()) throw new Error("적용 사유를 입력하세요 (예: 제주 조례 원문 대조 완료).");
      const effectiveFrom = effectiveIso(eff);
      setBusy(true);
      const r = await api<{ version: number; warnings: string[] }>(`/api/admin/fee-rules/${draft.version}/activate`, {
        method: "POST",
        json: { reason: reason.trim(), ...(effectiveFrom ? { effectiveFrom } : {}) },
      });
      onActivated(r.version, r.warnings ?? []);
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
  }
  return (
    <div className="rs-banner" role="group" aria-label={`초안 v${draft.version} 검토·적용`} style={{ display: "grid", gap: 8 }}>
      <b>초안 v{draft.version} — 아직 적용되지 않았습니다</b>
      {draft.note && <span className="pre">메모: {draft.note}</span>}
      <span>지금 적용 중인 v{cur.version}과 다른 곳: {diff.length ? diff.join(", ") : "없음"}</span>
      <div className="grid2">
        <label>적용 사유 *<input maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="예: 제주 조례 원문 대조 완료" aria-required="true" /></label>
        <label>적용 시작 일시 (선택)<input type="datetime-local" value={eff} onChange={(e) => setEff(e.target.value)} /><span className="fine">비우면 바로 적용. 과거로는 지정할 수 없습니다. 이미 확인된 계약은 바뀌지 않습니다.</span></label>
      </div>
      <div className="acts-row"><button className="mini pri" disabled={busy} onClick={activate}>{busy ? "적용 중…" : "이 초안 적용"}</button></div>
      <ErrorBox error={err} />
    </div>
  );
}

function ChangeFooter({ reason, setReason, eff, setEff, busy, onSave, onCancel, draft, setDraft }: { reason: string; setReason: (s: string) => void; eff: string; setEff: (s: string) => void; busy: boolean; onSave: () => void; onCancel: () => void; draft: boolean; setDraft: (b: boolean) => void }) {
  return (
    <>
      <div className="grid2" style={{ marginTop: 10 }}>
        <label>변경 사유 *<input maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="예: 제주도 조례 개정 반영" aria-required="true" /></label>
        {!draft && <label>적용 시작 일시 (선택)<input type="datetime-local" value={eff} onChange={(e) => setEff(e.target.value)} /><span className="fine">비우면 저장 즉시 적용. 과거로는 지정할 수 없습니다.</span></label>}
      </div>
      <label className="chkrow" style={{ marginTop: 8 }}>
        <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} />
        <span>초안으로 저장 (바로 적용하지 않음 — 나중에 &lsquo;버전 이력&rsquo;에서 확인 후 적용)</span>
      </label>
      <div className="acts-row" style={{ marginTop: 10 }}>
        <button className="mini pri" disabled={busy} onClick={onSave}>{busy ? "저장 중…" : draft ? "초안으로 저장" : "새 버전으로 저장"}</button>
        <button className="mini" disabled={busy} onClick={onCancel}>취소</button>
      </div>
    </>
  );
}

// ───────────────────────────── (b) 배분 규칙 ─────────────────────────────

function SplitTables({ v, ov }: { v: Version; ov: Overview }) {
  return (
    <div className="rs-grid">
      {GROUPS.map((g) => {
        const rows = v.splits.filter((s) => s.dealKind === g.dealKind && s.payerSide === g.payerSide);
        const sum = rows.reduce((a, r) => a + r.ratioBp, 0);
        return (
          <div key={`${g.dealKind}-${g.payerSide}`} className="tblwrap">
            <table className="tbl">
              <caption className="rs-cap">{g.dealKind === "LEASE" ? "임대" : "매매"} · {SIDE_KO[g.payerSide]} 수수료</caption>
              <thead><tr><th scope="col">당사자 유형</th><th scope="col">비율</th></tr></thead>
              <tbody>
                {rows.length === 0 && <tr><td colSpan={2}><span className="bd miss">미설정</span></td></tr>}
                {rows.map((r) => <tr key={r.partyTypeId}><td>{partyName(ov, r.partyTypeId)}</td><td className="money">{pctBp(r.ratioBp)}</td></tr>)}
                {rows.length > 0 && <tr><td><b>합계</b></td><td className="money"><b>{pctBp(sum)}</b></td></tr>}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}

interface EditSplit { partyTypeId: string; pct: string }

function SplitsTab({ ov, reload }: { ov: Overview; reload: () => Promise<void> }) {
  const cur = ov.current;
  const sale = saleMissing(cur);
  const [editing, setEditing] = useState(sale);
  const [ok, setOk] = useState<string | null>(null);
  if (!cur) return <p className="empty">적용 중인 규칙 버전이 없습니다.</p>;
  return (
    <section className="asec" aria-labelledby="s-split">
      <h2 id="s-split">배분 규칙 <span className="lock">거래 종류 × 수수료 내는 쪽 → 당사자 유형별 %</span></h2>
      <VersionMeta v={cur} />
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      {!editing ? (
        <>
          <SplitTables v={cur} ov={ov} />
          <p className="fine">나머지(끝수)는 {partyName(ov, cur.remainderPartyTypeId)}에 귀속됩니다. 각 행 합계는 100%여야 합니다.</p>
          <div className="acts-row"><button className="mini pri" onClick={() => { setOk(null); setEditing(true); }}>배분 규칙 수정 (새 버전)</button></div>
        </>
      ) : (
        <SplitsEditor
          key={cur.version}
          cur={cur}
          ov={ov}
          onCancel={() => setEditing(false)}
          onSaved={async (n, w, dr) => {
            setEditing(false);
            setOk(`${dr ? `초안 v${n}을 만들었습니다 (아직 적용 전 — 버전 이력에서 확인 후 적용).` : `버전 ${n}을 만들었습니다.`}${w.length ? ` 경고: ${warnsText(w)}` : ""}`);
            await reload();
          }}
        />
      )}
    </section>
  );
}

function SplitsEditor({ cur, ov, onCancel, onSaved }: { cur: Version; ov: Overview; onCancel: () => void; onSaved: (version: number, warnings: string[], draft: boolean) => void }) {
  const initial = useMemo(() => {
    const m: Record<string, EditSplit[]> = {};
    for (const g of GROUPS) m[`${g.dealKind}|${g.payerSide}`] = cur.splits.filter((s) => s.dealKind === g.dealKind && s.payerSide === g.payerSide).map((s) => ({ partyTypeId: s.partyTypeId, pct: bpToInput(s.ratioBp) }));
    return m;
  }, [cur]);
  const [groups, setGroups] = useState(initial);
  const [reason, setReason] = useState("");
  const [eff, setEff] = useState("");
  const [draft, setDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const parties = ov.partyTypes.filter((p) => p.active && p.resolver !== "PRODUCT_SUPPLIER");

  const setGroup = (k: string, rows: EditSplit[]) => setGroups({ ...groups, [k]: rows });
  const changed = Object.keys(groups).filter((k) => JSON.stringify(groups[k]) !== JSON.stringify(initial[k]));

  async function save() {
    setErr(null);
    try {
      if (!changed.length) throw new Error("바뀐 내용이 없습니다.");
      if (!reason.trim()) throw new Error("변경 사유를 입력하세요.");
      const splitGroups = changed.map((k) => {
        const [dealKind, payerSide] = k.split("|");
        const label = `${dealKind === "LEASE" ? "임대" : "매매"} · ${SIDE_KO[payerSide!]}`;
        const rows = groups[k]!.map((r, i) => {
          if (!r.partyTypeId) throw new Error(`${label} ${i + 1}번째 행: 당사자 유형을 고르세요.`);
          const bp = parsePct(r.pct);
          if (bp === null) throw new Error(`${label} ${i + 1}번째 행: 비율을 0~100(%)로 입력하세요 (소수점 2자리까지).`);
          return { partyTypeId: r.partyTypeId, ratioBp: bp };
        });
        if (new Set(rows.map((r) => r.partyTypeId)).size !== rows.length) throw new Error(`${label}: 같은 당사자 유형이 두 번 있습니다.`);
        const sum = rows.reduce((a, r) => a + r.ratioBp, 0);
        if (rows.length && sum !== 10000) throw new Error(`${label}: 합계가 ${pctBp(sum)}입니다. 100%가 되어야 저장됩니다.`);
        return { dealKind, payerSide, rows };
      });
      const effectiveFrom = draft ? undefined : effectiveIso(eff);
      setBusy(true);
      const r = await api<{ version: number; warnings: string[] }>("/api/admin/fee-rules/derive", {
        method: "POST",
        json: { from: cur.version, reason: reason.trim(), ...(effectiveFrom ? { effectiveFrom } : {}), ...(draft ? { draft: true } : {}), changes: { splitGroups } },
      });
      onSaved(r.version, r.warnings ?? [], draft);
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
  }

  return (
    <div className="rs-sub">
      <div className="rs-grid">
        {GROUPS.map((g) => {
          const k = `${g.dealKind}|${g.payerSide}`;
          const rows = groups[k] ?? [];
          const bps = rows.map((r) => parsePct(r.pct));
          const sum = bps.reduce<number>((a, b) => a + (b ?? 0), 0);
          const okSum = rows.length === 0 || (sum === 10000 && bps.every((b) => b !== null));
          const title = `${g.dealKind === "LEASE" ? "임대" : "매매"} · ${SIDE_KO[g.payerSide]} 수수료`;
          return (
            <fieldset key={k} className={`rs-row rs-split${g.dealKind === "SALE" && rows.length === 0 ? " rs-warn" : ""}`}>
              <legend>{title}{changed.includes(k) ? " (수정함)" : ""}</legend>
              {rows.length === 0 && <p className="fine" style={{ margin: 0 }}>{g.dealKind === "SALE" ? "미설정 — 행을 추가해 매매 배분을 입력하세요." : "행 없음 (비워 두면 이 쪽 수수료는 '규칙 미설정')"}</p>}
              {rows.map((r, i) => (
                <div key={i} className="rs-srow">
                  <label>
                    <span className="sr-only">{title} {i + 1}번째 당사자 유형</span>
                    <select value={r.partyTypeId} onChange={(e) => setGroup(k, rows.map((x, j) => (j === i ? { ...x, partyTypeId: e.target.value } : x)))}>
                      <option value="">당사자 유형 선택</option>
                      {parties.map((p) => <option key={p.id} value={p.id}>{p.nameKo}</option>)}
                    </select>
                  </label>
                  <label className="rs-pct">
                    <span className="sr-only">{title} {i + 1}번째 비율(%)</span>
                    <input inputMode="decimal" value={r.pct} onChange={(e) => setGroup(k, rows.map((x, j) => (j === i ? { ...x, pct: e.target.value } : x)))} aria-invalid={parsePct(r.pct) === null || undefined} />
                    <span aria-hidden="true">%</span>
                  </label>
                  <button type="button" className="mini sm" onClick={() => setGroup(k, rows.filter((_, j) => j !== i))} aria-label={`${title} ${i + 1}번째 행 삭제`}>삭제</button>
                </div>
              ))}
              <div className="acts-row">
                <button type="button" className="mini sm" onClick={() => setGroup(k, [...rows, { partyTypeId: "", pct: "" }])}>＋ 행 추가</button>
                <span className={okSum ? "rs-sum ok" : "rs-sum bad"} aria-live="polite">합계 {pctBp(sum)}{rows.length && !okSum ? " — 100%가 되어야 합니다" : ""}</span>
              </div>
            </fieldset>
          );
        })}
      </div>
      <ChangeFooter reason={reason} setReason={setReason} eff={eff} setEff={setEff} busy={busy} onSave={save} onCancel={onCancel} draft={draft} setDraft={setDraft} />
      <ErrorBox error={err} />
      <p className="fine">저장하면 새 규칙 버전이 생깁니다. 이미 확인된 계약 중 &lsquo;규칙 미설정&rsquo;인 건은 정산 화면에서 &lsquo;현재 규칙 적용&rsquo;을 눌러야 반영됩니다.</p>
    </div>
  );
}
