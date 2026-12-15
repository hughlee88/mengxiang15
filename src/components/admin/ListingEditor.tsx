"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  DEAL_TYPES, DIRECTIONS, LEGAL_FIELDS, OBJ_TYPES, OFFICE_FIELDS, PROPERTY_TYPES, RENT_AREAS, TERMS_FIELDS, estFieldsFor,
  type PropertyType, type RentArea,
} from "@/lib/listing-fields";
import { formatWon } from "@/lib/money";
import type { toStaffListing } from "@/server/listings/serialize";
import type { propertySuggestions } from "@/server/properties/service";
import { api, ApiErr } from "./api";
import { CoordsField, coordsToApi } from "./CoordsField";
import { formatPoint } from "@/lib/geo";
import { ErrorBox, MissingList } from "./ErrorBox";
import { CONTRACT_CLOSE_CONFIRM, RELIST_CONFIRM, SEC_KO, STATUS_KO, fmtDateTime } from "./labels";
import { MediaManager } from "./MediaManager";
import { CopyNo } from "./CopyNo";
import { RawSection } from "./RawSection";
import { StaleBadge, TranslationPanel } from "./TranslationPanel";
import { FlashProvider, useFlash } from "./flash";
import { clearDraft, restoreDraft, saveDraft, type DraftState } from "./listing-draft";
import { useMe } from "./StaffShell";
import { PropertyBadge, PropertySection, propertyFormOf, propertyPatch, type PropertyForm } from "./PropertySection";
import { ImportPanel, ImportReportView, ImportReviewPanel, LegalConfirmBanner, type ImportReport } from "./ImportPanels";

export type PropertySuggestions = NonNullable<Awaited<ReturnType<typeof propertySuggestions>>>;
/** GET /api/listings/:id (staff) — toStaffListing + propertySuggestions (BROKER / ADMIN) */
export type StaffListing = ReturnType<typeof toStaffListing> & { propertySuggestions?: PropertySuggestions | null };
type Vals = Record<string, string>;

const OPTION_LABELS: Record<string, Record<string, { ko: string }>> = { objType: OBJ_TYPES, dealType: DEAL_TYPES, direction: DIRECTIONS };

const str = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "boolean" ? (v ? "1" : "0") : String(v));

function initVals(l: StaffListing) {
  const legal: Vals = {};
  for (const f of LEGAL_FIELDS) legal[f.key] = str(l.legal[f.key]);
  const terms: Vals = {};
  for (const f of TERMS_FIELDS) terms[f.key] = str(l.terms[f.key]);
  const est: Vals = {};
  if (l.sec === "estate") for (const f of estFieldsFor(l)) est[f.key] = str(l.est[f.key]);
  return { area: l.area ?? "", linkUrl: l.linkUrl ?? "", location: formatPoint(l.location), legal, terms, est };
}

class FormErr extends Error {}

/** form string → API value for a field type. Throws FormErr with a Korean message. */
function toApi(type: string, label: string, v: string): unknown {
  const s = v.trim();
  if (type === "money") {
    const d = s.replace(/[,\s₩원]/g, "");
    if (!d) return null;
    if (!/^\d{1,15}$/.test(d)) throw new FormErr(`${label}: 숫자(원)만 입력하세요.`);
    return d;
  }
  if (type === "int") {
    if (!s) return null;
    if (!/^\d{1,4}$/.test(s)) throw new FormErr(`${label}: 정수를 입력하세요.`);
    return Number(s);
  }
  if (type === "b") return s === "" ? null : s === "1";
  if (type === "n") {
    if (!s) return null;
    if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new FormErr(`${label}: 숫자를 입력하세요 (소수점 2자리까지).`);
    return s;
  }
  return s === "" ? null : s;
}

export function ListingEditor({ id, justCreated = false }: { id: string; justCreated?: boolean }) {
  const [l, setL] = useState<StaffListing | null>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  // last import report: kept here because EditorBody remounts after every change (key=updatedAt)
  const [report, setReport] = useState<ImportReport | null>(null);

  const reload = useCallback(async () => {
    try {
      setL(await api<StaffListing>(`/api/listings/${id}`));
    } catch (e) {
      setLoadErr(e);
    }
  }, [id]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    reload();
  }, [reload]);

  if (loadErr) {
    return (
      <>
        <ErrorBox error={loadErr} />
        <Link className="mini" href="/admin">목록으로</Link>
      </>
    );
  }
  if (!l) return <div className="empty" role="status">불러오는 중…</div>;
  // success messages live in FlashProvider, outside the subtree that remounts on every save (key=updatedAt)
  return (
    <FlashProvider>
      {justCreated && <NewListingNotice no={l.listingNo} />}
      <EditorBody key={l.updatedAt} l={l} onChange={setL} report={report} setReport={setReport} />
    </FlashProvider>
  );
}

function EditorBody({
  l, onChange, report, setReport,
}: {
  l: StaffListing;
  onChange: (l: StaffListing) => void;
  report: ImportReport | null;
  setReport: (r: ImportReport | null) => void;
}) {
  const me = useMe();
  const groups = new Set(l.editableGroups);
  const can = (g: string) => groups.has(g as never);
  const init = useMemo(() => initVals(l), [l]);
  const propInit = useMemo(() => propertyFormOf(l.property), [l.property]);
  const koInit = useMemo(() => ({ title: l.i18n.ko?.title ?? "", desc: l.i18n.ko?.desc ?? "", tags: (l.i18n.ko?.tags ?? []).join(", ") }), [l.i18n.ko]);
  // unsaved input kept on this device comes back (left for 자료 올리기 / page reloaded / remounted) — see listing-draft.ts
  const [first] = useState(() => restoreDraft(l.id, { vals: init, prop: propInit, ko: koInit }));
  const [vals, setVals] = useState(first.state.vals);
  const [prop, setProp] = useState<PropertyForm>(first.state.prop as PropertyForm);
  const [ko, setKo] = useState(first.state.ko);
  const [restoredCount, setRestoredCount] = useState(first.restored);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useFlash("editor");
  const building = l.ptype !== "land";
  const title = l.i18n.ko?.title || l.i18n["zh-CN"]?.title || "(제목 없음)";
  const kindLabel = l.sec === "rent" ? "임대" : PROPERTY_TYPES[l.ptype as PropertyType]?.ko ?? "부동산";

  const set = (grp: "legal" | "terms" | "est", k: string, v: string) => setVals((s) => ({ ...s, [grp]: { ...s[grp], [k]: v } }));

  const editableFieldGroups = ["area", "property", "link", "location", "legal", "terms", "est"].filter(can);
  const canReadProperty = me.permissions.includes("property:read");
  /** ADMIN editing legal / terms / est only because imported data awaits the platform review */
  const adminReviewEdit = me.role === "ADMIN" && l.importReview === "REQUIRED";
  const koEditable = can("i18n:original");
  const anyEditable = editableFieldGroups.length > 0 || koEditable;
  /** unsaved edits in this form (승인 요청 waits for a save; leaving the page asks first) */
  const dirty =
    JSON.stringify(vals) !== JSON.stringify(init) ||
    JSON.stringify(prop) !== JSON.stringify(propInit) ||
    ko.title !== koInit.title || ko.desc !== koInit.desc || ko.tags !== koInit.tags;
  // keep a copy of unsaved input on this device (dropped once nothing is unsaved)
  useEffect(() => {
    if (dirty) saveDraft(l.id, { vals: init, prop: propInit, ko: koInit } as DraftState, { vals, prop, ko } as DraftState);
    else clearDraft(l.id);
  }, [dirty, vals, prop, ko, init, propInit, koInit, l.id]);
  function discardRestored() {
    clearDraft(l.id);
    setVals(init);
    setProp(propInit);
    setKo(koInit);
    setRestoredCount(0);
  }
  // moving to another screen inside the app (자료 올리기, menu, 목록) with unsaved input: save first or stay.
  // (beforeunload below only covers closing / reloading the browser page.)
  const router = useRouter();
  const saveRef = useRef<() => Promise<boolean>>(async () => true);
  useEffect(() => {
    if (!dirty) return;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const to = new URL(a.href, window.location.href);
      if (to.origin !== window.location.origin || (to.pathname === window.location.pathname && to.search === window.location.search)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!window.confirm("입력한 내용을 아직 저장하지 않았습니다.\n\n[확인] 저장하고 이동합니다.\n[취소] 이 화면에 머뭅니다.")) return;
      void saveRef.current().then((saved) => {
        if (saved) router.push(to.pathname + to.search + to.hash);
      });
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [dirty, router]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  /** 거래 형태 decides which price items apply: 매매 → 매매가; otherwise 보증금·월 차임. A filled-in value always shows. */
  const priceHidden = (key: string) => {
    const deal = vals.legal.dealType;
    if (!deal || (vals.legal[key] ?? "") !== "") return false;
    return deal === "SALE" ? key === "deposit" || key === "rent" : key === "sale";
  };

  /** true when everything is saved (or there was nothing to save) */
  async function save(): Promise<boolean> {
    setErr(null);
    setOk(null);
    const patch: Record<string, unknown> = {};
    try {
      if (can("area") && vals.area !== init.area) patch.area = vals.area || null;
      if (can("link") && vals.linkUrl.trim() !== init.linkUrl) patch.linkUrl = vals.linkUrl.trim() || null;
      if (can("location")) {
        let loc: ReturnType<typeof coordsToApi>;
        try {
          loc = coordsToApi(vals.location, init.location);
        } catch (e) {
          throw new FormErr((e as Error).message);
        }
        if (loc !== undefined) patch.location = loc;
      }
      if (can("property")) Object.assign(patch, propertyPatch(prop, propInit, l.property?.id ?? null) ?? {});
      if (can("legal")) {
        const p: Record<string, unknown> = {};
        // land: ★ building-only items are never sent (server: FIELD_NOT_FOR_LAND)
        for (const f of LEGAL_FIELDS.filter((x) => building || !x.buildingOnly)) if (vals.legal[f.key] !== init.legal[f.key]) p[f.key] = toApi(f.type === "s" || f.type === "d" ? "t" : f.type, f.ko, vals.legal[f.key]!);
        if (Object.keys(p).length) patch.legal = p;
      }
      if (can("terms")) {
        const p: Record<string, unknown> = {};
        for (const f of TERMS_FIELDS) if (vals.terms[f.key] !== init.terms[f.key]) p[f.key] = toApi(f.type, f.ko, vals.terms[f.key]!);
        if (Object.keys(p).length) patch.terms = p;
      }
      if (can("est") && l.sec === "estate") {
        const p: Record<string, unknown> = {};
        for (const f of estFieldsFor(l)) if (vals.est[f.key] !== init.est[f.key]) p[f.key] = f.type === "n" ? toApi("n", f.ko, vals.est[f.key]!) : vals.est[f.key]!.trim() || null;
        if (Object.keys(p).length) patch.est = p;
      }
    } catch (e) {
      setErr(e);
      return false;
    }
    const koTags = ko.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    const koChanged = koEditable && (ko.title !== (l.i18n.ko?.title ?? "") || ko.desc !== (l.i18n.ko?.desc ?? "") || koTags.join("\u0000") !== (l.i18n.ko?.tags ?? []).join("\u0000"));
    if (!Object.keys(patch).length && !koChanged) {
      clearDraft(l.id);
      setOk("바뀐 내용이 없습니다.");
      return true;
    }
    if (koTags.length > 8) {
      setErr(new FormErr("태그는 8개까지 입력할 수 있습니다."));
      return false;
    }
    setSaving(true);
    try {
      let next = l;
      const before = l.status;
      if (Object.keys(patch).length) next = await api<StaffListing>(`/api/listings/${l.id}`, { method: "PATCH", json: patch });
      if (koChanged) next = await api<StaffListing>(`/api/listings/${l.id}/i18n/ko`, { method: "PUT", json: { title: ko.title, desc: ko.desc, tags: koTags } });
      setSaving(false);
      clearDraft(l.id);
      onChange(next);
      const msgs = [next.status !== before ? `저장했습니다. 법정 항목·조건·외부 링크가 바뀌어 다시 승인 대기(${STATUS_KO[next.status]})로 바뀌었습니다.` : "저장했습니다."];
      if ((patch.property || patch.propertyId) && next.property) {
        const n = (next.propertySuggestions?.sameUnit.length ?? 0) + (next.propertySuggestions?.sameBuilding.length ?? 0);
        msgs.push(`호실 ${next.property.propertyNo}에 연결했습니다.${n && next.status === "draft" ? ` 불러올 수 있는 이전 매물이 ${n}건 있습니다.` : ""}`);
      }
      if (me.role === "ADMIN" && (patch.legal || patch.est) && next.legalConfirmation.required) msgs.push("법정 항목을 고쳐 공인중개사가 다시 확인해야 합니다.");
      setOk(msgs.join(" "));
      return true;
    } catch (e) {
      setSaving(false);
      setErr(e);
      return false;
    }
  }
  saveRef.current = save;

  function input(grp: "legal" | "terms" | "est", key: string, label: string, type: string, editable: boolean, options?: readonly string[]) {
    const id = `f-${grp}-${key}`;
    const v = vals[grp][key] ?? "";
    // legal items (key) and required 임대 조건 ("terms.<key>", rent: minimum rental period) show a red *미입력
    const missing = (grp === "legal" || grp === "terms") && l.missingLegal.some((m) => m.key === (grp === "terms" ? `terms.${key}` : key));
    const common = { id, disabled: !editable, "aria-invalid": missing || undefined } as const;
    let el: React.ReactNode;
    if (type === "s") {
      el = (
        <select {...common} value={v} onChange={(e) => set(grp, key, e.target.value)}>
          <option value="">선택</option>
          {options?.map((o) => <option key={o} value={o}>{OPTION_LABELS[key]?.[o]?.ko ?? o}</option>)}
        </select>
      );
    } else if (type === "b") {
      el = (
        <select {...common} value={v} onChange={(e) => set(grp, key, e.target.value)}>
          <option value="">선택</option>
          <option value="1">예</option>
          <option value="0">아니오</option>
        </select>
      );
    } else {
      el = (
        <input
          {...common}
          type={type === "d" ? "date" : "text"}
          inputMode={type === "money" || type === "int" ? "numeric" : type === "n" ? "decimal" : undefined}
          value={v}
          onChange={(e) => set(grp, key, e.target.value)}
        />
      );
    }
    return (
      <label key={id} htmlFor={id} style={missing ? { color: "var(--errInk)" } : undefined}>
        {label}{missing ? " *미입력" : ""}
        {el}
        {type === "money" && v && /^\d+$/.test(v.replace(/[,\s]/g, "")) && <span className="fine">{formatWon(Number(v.replace(/[,\s]/g, "")))}</span>}
      </label>
    );
  }

  const lock = (who: string) => <span className="lock">{who}</span>;

  return (
    <>
      <div className="row" style={{ marginBottom: 10 }}>
        <div>
          <Link href="/admin" className="fine">← 매물 목록</Link>
          <div style={{ margin: "6px 0" }}><CopyNo no={l.listingNo} big /></div>
          <h1 style={{ fontSize: 20, margin: "4px 0" }}>{title}</h1>
          <div className="badges">
            <span className={`bd ${l.status}`}>{STATUS_KO[l.status]}</span>
            <span className="bd">{l.sec === "rent" ? SEC_KO.rent : `${SEC_KO.estate} · ${kindLabel}`}</span>
            <StaleBadge show={!!(l.i18n["zh-CN"]?.stale || l.officeI18n["zh-CN"]?.stale)} />
            {l.importReview === "REQUIRED" && <span className="bd pending">불러온 자료 · 운영자 검토 필요</span>}
            {l.legalConfirmation.required && <span className="bd miss">법정 항목 중개사 확인 필요</span>}
          </div>
          {l.property && (
            <div className="acts-row" style={{ marginTop: 6 }}>
              <PropertyBadge p={l.property} canOpen={canReadProperty} />
              {l.property.isMaster && <span className="bd approved">★ 호실 대표 자료</span>}
            </div>
          )}
        </div>
      </div>

      <LegalConfirmBanner l={l} role={me.role} onChange={onChange} />
      {report && <ImportReportView r={report} onClose={() => setReport(null)} />}

      {restoredCount > 0 && dirty && (
        <div className="newmsg" role="status">
          <b>저장하지 않았던 입력 {restoredCount}개를 되살렸습니다.</b> 내용을 확인한 뒤 아래 &lsquo;저장&rsquo;을 누르세요.
          <div className="acts-row" style={{ marginTop: 6 }}>
            <button className="mini" type="button" onClick={() => { if (window.confirm("되살린 입력을 버리고 저장된 내용으로 돌아갈까요?")) discardRestored(); }}>되살린 입력 버리기</button>
          </div>
        </div>
      )}

      <StatusPanel l={l} role={me.role} onChange={onChange} dirty={dirty} onSave={save} saving={saving} />

      <ImportReviewPanel l={l} role={me.role} onChange={onChange} />

      {(can("property") || l.property) && (
        <PropertySection l={l} form={prop} setForm={setProp} editable={can("property")} canOpen={canReadProperty} onSave={save} saving={saving} />
      )}

      {me.permissions.includes("listing:import") && (
        <ImportPanel
          l={l}
          onChange={onChange}
          onReport={(r) => {
            setReport(r);
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
        />
      )}

      <section className="asec" aria-labelledby="s-area">
        <h2 id="s-area">구분 {lock("플랫폼·중개사")}</h2>
        <div className="grid2">
          {l.sec === "rent" ? (
            <label htmlFor="f-area">
              지역(동)
              <select id="f-area" value={vals.area} disabled={!can("area")} onChange={(e) => setVals((s) => ({ ...s, area: e.target.value }))}>
                {(Object.keys(RENT_AREAS) as RentArea[]).map((a) => <option key={a} value={a}>{RENT_AREAS[a].ko}</option>)}
              </select>
            </label>
          ) : (
            <>
              <label>유형<input value={kindLabel} disabled /></label>
              <label htmlFor="f-area">
                지역(동) · 房产 탭 필터 (선택)
                <select id="f-area" value={vals.area} disabled={!can("area")} onChange={(e) => setVals((s) => ({ ...s, area: e.target.value }))}>
                  <option value="">선택 안 함</option>
                  {(Object.keys(RENT_AREAS) as RentArea[]).map((a) => <option key={a} value={a}>{RENT_AREAS[a].ko}</option>)}
                </select>
              </label>
            </>
          )}
        </div>
      </section>

      {me.permissions.includes("listing:raw") && <RawSection l={l} onChange={onChange} />}

      {/* per-category media manager: ADMIN (and read-only for interpreters); brokers upload originals instead (원본 자료) */}
      {me.role !== "BROKER" && <MediaManager l={l} canEdit={can("media")} canConfirmSibling={me.role === "ADMIN"} canMarkReference={me.role === "ADMIN" && can("media")} onChange={onChange} />}

      <section className="asec" aria-labelledby="s-ko">
        <h2 id="s-ko">한국어 소개 (원문) {lock("플랫폼·중개사")}</h2>
        <div style={{ display: "grid", gap: 10 }}>
          <label htmlFor="ko-title">제목<input id="ko-title" maxLength={100} value={ko.title} disabled={!koEditable} onChange={(e) => setKo({ ...ko, title: e.target.value })} /></label>
          <label htmlFor="ko-desc">소개문<textarea id="ko-desc" rows={5} maxLength={3000} value={ko.desc} disabled={!koEditable} onChange={(e) => setKo({ ...ko, desc: e.target.value })} /></label>
          <label htmlFor="ko-tags">태그 (쉼표로 구분, 8개까지)<input id="ko-tags" value={ko.tags} disabled={!koEditable} onChange={(e) => setKo({ ...ko, tags: e.target.value })} /></label>
        </div>
        <p className="fine">한국어 원문을 바꾸면 통역원이 중국어 번역을 다시 확인합니다. 고객 화면에는 통역원이 &lsquo;공개&rsquo;로 검수한 번역만 표시됩니다.</p>
      </section>

      <section className="asec" aria-labelledby="s-link">
        <h2 id="s-link">외부 링크 (선택) {lock("플랫폼·중개사")}</h2>
        <label htmlFor="f-link">
          홈페이지·상세페이지 주소
          <input
            id="f-link" type="url" inputMode="url" maxLength={500} placeholder="https://" value={vals.linkUrl} disabled={!can("link")}
            onChange={(e) => setVals((s) => ({ ...s, linkUrl: e.target.value }))} aria-describedby="f-link-h"
          />
        </label>
        <p className="fine" id="f-link-h">
          중개사무소가 직접 만든 홈페이지·매물 소개 페이지 주소 (https:// 또는 http://). 고객 화면에 &lsquo;외부 사이트&rsquo; 버튼으로 새 창에서 열립니다. 비우면 표시하지 않습니다. 공개 중인 매물에서 중개사가 바꾸면 다시 승인을 받아야 합니다.
        </p>
      </section>

      <section className="asec" aria-labelledby="s-loc">
        <h2 id="s-loc">지도 좌표 (선택) {lock("플랫폼·중개사")}</h2>
        <CoordsField
          id="f-loc" value={vals.location} disabled={!can("location")} name={title} onChange={(v) => setVals((s) => ({ ...s, location: v }))}
          status={l.coordsStatus} initial={init.location}
          note="비워 두면 법정 표시 '소재지'로 자동으로 찾습니다. 고객 화면에 정확한 위치가 표시됩니다. 공개 중인 매물에서 바꿔도 다시 승인받지 않습니다."
        />
      </section>

      <section className="asec" aria-labelledby="s-legal">
        <h2 id="s-legal">법정 표시사항 {lock(adminReviewEdit ? "공인중개사 · 불러온 자료 검토 중 운영자 수정 가능" : "공인중개사 전용")}</h2>
        {!can("legal") && <p className="fine">법정 표시 항목은 공인중개사만 입력·수정할 수 있습니다.</p>}
        {adminReviewEdit && can("legal") && (
          <p className="missing" style={{ background: "var(--warn)", color: "var(--warnInk)" }}>
            불러온 자료 검토 중이라 운영자도 법정 표시 항목을 고칠 수 있습니다. 고쳐 저장하면 공인중개사의 법정 항목 확인이 취소되어, 공인중개사가 다시 확인해야 승인할 수 있습니다. 변경 내용은 기록에 남습니다.
          </p>
        )}
        <div className="grid2">
          {LEGAL_FIELDS.filter((f) => (building || !f.buildingOnly) && !priceHidden(f.key)).map((f) => input("legal", f.key, f.ko, f.type, can("legal"), f.options))}
        </div>
        <h3>중개사무소 · 개업공인중개사 <span className="lock">사무소 정보 (읽기 전용)</span></h3>
        <div className="grid2">
          {OFFICE_FIELDS.map((f) => {
            const miss = l.missingLegal.some((m) => m.key === `office.${f.key}`);
            return (
              <label key={f.key} style={miss ? { color: "var(--errInk)" } : undefined}>
                {f.ko}{miss ? " *미입력" : ""}
                <input value={l.office[f.key] ?? ""} disabled aria-invalid={miss || undefined} />
              </label>
            );
          })}
        </div>
        <p className="fine">사무소 정보는 매물마다 입력하지 않고 소속 중개사무소 정보에서 가져옵니다.</p>
      </section>

      {(l.sec === "rent" || building) && (
        <section className="asec" aria-labelledby="s-terms">
          <h2 id="s-terms">임대 조건 {lock(adminReviewEdit ? "공인중개사 · 검토 중 운영자 수정 가능" : "공인중개사 전용")}</h2>
          <div className="grid2">{TERMS_FIELDS.map((f) => input("terms", f.key, f.ko, f.type, can("terms")))}</div>
          <p className="fine">고객이 의향서에서 권장 인원보다 많은 인원을 고르면 이 내용이 팝업으로 표시됩니다. 체류일수가 최소 기간(개월 × 28일)보다 짧으면 제출할 수 없습니다.{l.sec === "rent" ? " 임대 매물은 '임대인 최소 요구 기간'(1개월 이상)을 넣어야 승인 요청·승인할 수 있습니다." : ""}</p>
        </section>
      )}

      {l.sec === "estate" && (
        <section className="asec" aria-labelledby="s-est">
          <h2 id="s-est">부동산 추가 표시 {lock(adminReviewEdit ? "공인중개사 · 검토 중 운영자 수정 가능" : "공인중개사 전용")}</h2>
          <div className="grid2">{estFieldsFor(l).map((f) => input("est", f.key, f.ko, f.type === "n" ? "n" : "t", can("est")))}</div>
          <p className="fine">시세·공시가격·평가가격은 자료가 있을 때만 입력합니다.</p>
        </section>
      )}

      {anyEditable && (
        <section className="asec" style={{ position: "sticky", bottom: 0, zIndex: 5 }}>
          <div className="acts-row">
            <button className="mini pri" onClick={() => void save()} disabled={saving} style={{ minWidth: 120 }}>{saving ? "저장 중…" : "저장"}</button>
            {dirty && !saving && <span className="fine" role="status">저장하지 않은 변경이 있습니다</span>}
            {ok && <span className="msg-ok" role="status">{ok}</span>}
          </div>
          {err instanceof FormErr ? <div className="missing" role="alert">{err.message}</div> : <ErrorBox error={err} />}
          {me.role === "BROKER" && l.status !== "draft" && l.status !== "pending" && (
            <p className="fine">공개 중인 매물의 법정 항목·임대 조건·외부 링크를 바꾸면 다시 운영자 승인을 받아야 합니다.</p>
          )}
        </section>
      )}

      <TranslationPanel
        l={l}
        canTranslate={can("i18n:translation")}
        canReview={can("i18n:review")}
        canTranslateOffice={me.permissions.includes("office:i18n:translate")}
        onChange={onChange}
      />
    </>
  );
}

function StatusPanel({
  l, role, onChange, dirty, onSave, saving,
}: {
  l: StaffListing;
  role: string;
  onChange: (l: StaffListing) => void;
  /** unsaved edits in the form below: 승인 요청 is disabled until they are saved (the request would not include them) */
  dirty: boolean;
  onSave: () => void;
  saving: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useFlash("status");

  async function act(action: string, label: string) {
    setErr(null);
    setMsg(null);
    if (action === "close_contract" && !window.confirm(CONTRACT_CLOSE_CONFIRM)) return;
    if (action === "relist" && !window.confirm(RELIST_CONFIRM)) return;
    if (action === "reject" && !reason.trim()) {
      setErr(new ApiErr(400, "REASON_REQUIRED", "반려 사유를 입력하세요."));
      return;
    }
    setBusy(true);
    try {
      const next = await api<StaffListing & { notice?: string | null }>(`/api/listings/${l.id}/transition`, { method: "POST", json: { action, ...(action === "reject" ? { reason } : {}) } });
      onChange(next);
      const zhPublished = next.i18n["zh-CN"]?.reviewStatus === "published" && !next.i18n["zh-CN"]?.stale;
      if (next.notice) setMsg(next.notice);
      else if (action === "close_contract") setMsg("계약 완료(비공개)로 바꿨습니다. 고객 화면에서 내려갔습니다. 승인·번역은 그대로 남아 있습니다.");
      else setMsg(action === "approve" || action === "unhide" || action === "relist" ? (zhPublished ? `${label} 처리했습니다. 고객 화면에 공개됩니다.` : `${label} 처리했습니다. 중국어 번역 검수가 끝나면 고객 화면에 공개됩니다.`) : `${label} 처리했습니다.`);
    } catch (e) {
      setErr(e);
    }
    setBusy(false);
  }
  async function remove() {
    if (!window.confirm("이 작성 중 매물을 삭제할까요? 사진·영상도 함께 지워집니다.")) return;
    setBusy(true);
    try {
      await api(`/api/listings/${l.id}`, { method: "DELETE" });
      router.push("/admin");
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  }

  const s = l.status;
  const buttons: React.ReactNode[] = [];
  /** reasons the ADMIN cannot approve now (server: IMPORT_REVIEW_REQUIRED / LEGAL_NOT_CONFIRMED) */
  const approveBlock: string[] = [];
  if (l.importReview === "REQUIRED") approveBlock.push("불러온 자료 검토가 끝나지 않았습니다. 아래 '불러온 자료 검토'에서 검토 완료를 누르세요.");
  if (l.legalConfirmation.required) approveBlock.push("공인중개사가 불러온(또는 운영자가 고친) 법정 표시 항목을 아직 확인하지 않았습니다.");
  // unhide only needs the import review (legal confirmation is checked on submit / approve)
  const blockList = s === "pending" ? approveBlock : (s === "hidden" || s === "contracted") && l.importReview === "REQUIRED" ? approveBlock.slice(0, 1) : [];
  if (role === "BROKER") {
    if (s === "draft")
      buttons.push(
        <button key="submit" className="mini acc" disabled={busy || dirty} aria-describedby={dirty ? "submit-dirty" : undefined} onClick={() => act("submit", "승인 요청")}>
          승인 요청(제출)
        </button>,
      );
    if (s === "pending") buttons.push(<button key="wd" className="mini" disabled={busy} onClick={() => act("withdraw", "회수")}>요청 회수</button>);
    if (s === "approved" || s === "hidden" || s === "contracted") buttons.push(<button key="wd" className="mini" disabled={busy} onClick={() => act("withdraw", "공개 중단")}>공개 중단하고 작성 중으로</button>);
    if (s === "draft") buttons.push(<button key="del" className="mini" disabled={busy} onClick={remove}>삭제</button>);
  }
  if (role === "ADMIN") {
    if (s === "pending") {
      buttons.push(
        <button key="ap" className="mini pri" disabled={busy || approveBlock.length > 0} aria-describedby={approveBlock.length ? "ap-block" : undefined} onClick={() => act("approve", "승인")}>
          승인(공개)
        </button>,
      );
      buttons.push(
        <span key="rj" className="acts-row">
          <input aria-label="반려 사유" placeholder="반려 사유" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} style={{ width: 240 }} />
          <button className="mini" disabled={busy} onClick={() => act("reject", "반려")}>반려</button>
        </span>,
      );
    }
    if (s === "approved") buttons.push(<button key="hide" className="mini" disabled={busy} onClick={() => act("hide", "숨김")}>숨기기</button>);
    if (s === "hidden")
      buttons.push(
        <button key="unhide" className="mini pri" disabled={busy || l.importReview === "REQUIRED"} aria-describedby={l.importReview === "REQUIRED" ? "ap-block" : undefined} onClick={() => act("unhide", "다시 공개")}>
          다시 공개
        </button>,
      );
  }
  // 계약 완료(비공개) / 다시 공개 — BROKER of the office and ADMIN (owner decision 2026-12-13)
  if (role === "BROKER" || role === "ADMIN") {
    if (s === "approved")
      buttons.push(<button key="cc" className="mini" disabled={busy} onClick={() => act("close_contract", "계약 완료(비공개)")}>계약 완료(비공개)로 내리기</button>);
    if (s === "contracted")
      buttons.push(<button key="rl" className="mini pri" disabled={busy} onClick={() => act("relist", "다시 공개")}>다시 공개</button>);
  }
  const blocked = l.missingLegal.length > 0;
  // LEGAL_INCOMPLETE already lists every missing item; TERMS_INCOMPLETE (승인 요청) lists only the 임대 조건 → keep the full list
  const showMissing = blocked && !(err instanceof ApiErr && err.code === "LEGAL_INCOMPLETE");

  return (
    <section className="asec" aria-labelledby="s-status">
      <h2 id="s-status">상태 · 승인</h2>
      <p style={{ margin: "0 0 8px" }}>
        현재 상태: <b>{STATUS_KO[s]}</b>
        {l.submittedAt && <span className="fine"> · 요청 {fmtDateTime(l.submittedAt)}</span>}
        {l.approvedAt && <span className="fine"> · 승인 {fmtDateTime(l.approvedAt)}</span>}
        {s === "contracted" && l.contractClosedAt && <span className="fine"> · 계약 완료로 내림 {fmtDateTime(l.contractClosedAt)}</span>}
      </p>
      {s === "contracted" && (
        <p className="fine" style={{ margin: "0 0 8px" }}>
          계약 완료(비공개): 고객 화면에는 보이지 않습니다. 승인과 번역은 그대로 남아 있어 &lsquo;다시 공개&rsquo;를 누르면 바로 공개됩니다.
          {role === "BROKER" ? " 법정 표시 항목·임대 조건을 고치면 다시 승인 대기로 바뀝니다." : ""}
        </p>
      )}
      {l.rejectReason && <div className="missing">반려 사유: {l.rejectReason}</div>}
      {buttons.length > 0 ? <div className="acts-row">{buttons}</div> : <p className="fine">이 계정에서 할 수 있는 상태 변경이 없습니다.</p>}
      {role === "BROKER" && s === "draft" && dirty && (
        <div id="submit-dirty" className="missing" style={{ background: "var(--warn)", color: "var(--warnInk)" }}>
          <b>먼저 저장하세요.</b> 저장하지 않은 변경이 있어 승인 요청을 할 수 없습니다.{" "}
          <button type="button" className="mini pri" disabled={saving} onClick={onSave}>{saving ? "저장 중…" : "지금 저장"}</button>
        </div>
      )}
      {role === "ADMIN" && blockList.length > 0 && (
        <div id="ap-block" className="missing" style={{ background: "var(--warn)", color: "var(--warnInk)" }}>
          <b>지금은 {s === "pending" ? "승인" : "다시 공개"}할 수 없습니다</b>
          <ul>{blockList.map((m) => <li key={m}>{m}</li>)}</ul>
        </div>
      )}
      {role === "BROKER" && s === "draft" && l.legalConfirmation.required && <p className="fine">승인 요청 전에 위의 &lsquo;법정 항목 확인 완료&rsquo;를 눌러 주세요.</p>}
      {showMissing && <MissingList live={false} items={l.missingLegal} title={role === "ADMIN" ? "승인 불가 · 미입력 법정 표시 항목·필수 임대 조건" : "공개(승인) 전에 채워야 할 법정 표시 항목·필수 임대 조건"} />}
      {!blocked && <p className="fine">법정 표시 항목{l.sec === "rent" ? "·필수 임대 조건" : ""}이 모두 입력되어 있습니다.</p>}
      {msg && <p className="msg-ok" role="status">{msg}</p>}
      <ErrorBox error={err} />
    </section>
  );
}

/** Shown once after a broker creates a listing (?new=1): the issued 물건 번호 + where to upload originals. */
function NewListingNotice({ no }: { no: string }) {
  useEffect(() => {
    // drop ?new=1 so a reload does not announce the number again
    const u = new URL(window.location.href);
    if (u.searchParams.has("new")) {
      u.searchParams.delete("new");
      window.history.replaceState(null, "", u);
    }
  }, []);
  return (
    <div className="newmsg" role="status">
      <b>물건 번호 {no}가 발급되었습니다. 이 번호로 사진·영상을 올려 주세요.</b>
      <div className="acts-row">
        <Link className="mini pri" href={`/admin/upload?no=${encodeURIComponent(no)}`}>자료 올리기 ({no})</Link>
        <span className="fine">아래에서 기본 정보와 법정 표시 항목을 입력하고 <b>&lsquo;저장&rsquo;</b>을 누른 뒤 자료를 올리면 편합니다. 저장하지 않고 자료 올리기로 가면 먼저 저장할지 묻습니다.</span>
      </div>
    </div>
  );
}
