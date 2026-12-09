"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CONTENT_EXTRA_FIELDS, CONTENT_SLUGS, ITEM_CONDITIONS, PARTNER_AREAS, PARTNER_CATEGORIES, SHOP_CATEGORIES, TOUR_AREAS, TRAVEL_UNITS, isNewOnlyCategory,
  type ContentType,
} from "@/lib/content-fields";
import { formatWon } from "@/lib/money";
import type { toStaffContent } from "@/server/content/serialize";
import { api } from "./api";
import { ContentMedia } from "./ContentMedia";
import { ContentTranslation } from "./ContentTranslation";
import { ErrorBox, MissingList } from "./ErrorBox";
import { FeeSplitPanel } from "./FeeSplitPanel";
import { warnsText } from "./warnings";
import { FlashProvider, useFlash } from "./flash";
import { CONTENT_TYPE_KO, STATUS_KO, contentSlugsFor, fmtDateTime, type ContentSlug } from "./labels";
import { canCreate } from "./ContentList";
import { useMe } from "./StaffShell";

export type StaffContent = ReturnType<typeof toStaffContent>;

type Kind = "text" | "money" | "int" | "select" | "bool" | "url";
interface FieldDef {
  key: string;
  label: string;
  kind: Kind;
  options?: [string, string][];
  /** ADMIN-only field (schemas.ts ADMIN_ONLY_FIELDS): hidden on create / read-only for suppliers */
  admin?: boolean;
  required?: boolean;
  hint?: string;
  max?: number;
}

const LINK_HINT = "업체가 직접 만든 홈페이지·랜딩 페이지 주소 (https:// 또는 http://). 고객 화면에 '외부 사이트' 버튼으로 새 창에서 열립니다. 비우면 표시하지 않습니다.";

const opts = (o: Record<string, { ko: string }>): [string, string][] => Object.entries(o).map(([k, v]) => [k, v.ko]);

/** business fields per type (src/server/content/schemas.ts) */
const FIELDS: Record<ContentType, FieldDef[]> = {
  SHOP_ITEM: [
    { key: "cat", label: "분류", kind: "select", options: opts(SHOP_CATEGORIES), required: true },
    { key: "cond", label: "상태", kind: "select", options: opts(ITEM_CONDITIONS), required: true },
    { key: "price", label: "판매가 (원)", kind: "money", required: true },
    { key: "stock", label: "재고 (0이면 품절)", kind: "int" },
    { key: "linkUrl", label: "외부 링크 (선택 · 홈페이지·상세페이지)", kind: "url", hint: LINK_HINT },
    { key: "official", label: "플랫폼 공식 상품", kind: "bool", admin: true },
    { key: "authCertified", label: "명품 정품 감정 확인 (감정서 확인함)", kind: "bool", admin: true, hint: "명품은 감정서를 확인해야 공개할 수 있습니다." },
    { key: "sellerType", label: "판매 주체", kind: "select", options: [["PLATFORM", "플랫폼"], ["SELLER", "개인 판매자"]], admin: true },
    { key: "sellerId", label: "판매자 계정", kind: "select", admin: true },
    { key: "sort", label: "정렬 순서 (작을수록 앞)", kind: "int", admin: true },
  ],
  TOUR: [
    { key: "area", label: "지역", kind: "select", options: [["", "선택 안 함"], ...opts(TOUR_AREAS)] },
    { key: "mapUrl", label: "지도 링크 (네이버·카카오·Amap 등 https)", kind: "url", hint: "Google 지도는 중국에서 열리지 않아 쓸 수 없습니다." },
    { key: "staffName", label: "중국어 상담원 이름", kind: "text", max: 40 },
    { key: "wechatId", label: "상담 위챗 ID", kind: "text", max: 40 },
    { key: "linkUrl", label: "외부 링크 (선택 · 홈페이지·상세페이지)", kind: "url", hint: LINK_HINT },
    { key: "agencyId", label: "여행사", kind: "select", admin: true },
    { key: "sort", label: "정렬 순서 (작을수록 앞)", kind: "int", admin: true },
  ],
  TRAVEL_PRODUCT: [
    { key: "tourId", label: "연결 관광지", kind: "select" },
    { key: "price", label: "가격 (원)", kind: "money", required: true },
    { key: "unit", label: "가격 단위", kind: "select", options: opts(TRAVEL_UNITS) },
    { key: "days", label: "일수", kind: "int" },
    { key: "minPeople", label: "최소 인원", kind: "int" },
    { key: "capacity", label: "최대 인원", kind: "int" },
    { key: "linkUrl", label: "외부 링크 (선택 · 홈페이지·상세페이지)", kind: "url", hint: LINK_HINT },
    { key: "agencyId", label: "여행사", kind: "select", admin: true, required: true },
    { key: "sort", label: "정렬 순서 (작을수록 앞)", kind: "int", admin: true },
  ],
  PARTNER: [
    { key: "name", label: "상점 이름 (한국어)", kind: "text", admin: true, required: true, max: 80 },
    { key: "category", label: "업종 (필수)", kind: "select", options: opts(PARTNER_CATEGORIES) },
    { key: "area", label: "지역 (필수)", kind: "select", options: [["", "선택하세요"], ...opts(PARTNER_AREAS)] },
    { key: "phone", label: "전화", kind: "text", max: 30 },
    { key: "wechatId", label: "위챗 ID", kind: "text", max: 40 },
    { key: "couponCode", label: "쿠폰 코드", kind: "text", max: 40 },
    { key: "mapUrl", label: "지도 링크 (https)", kind: "url", hint: "Google 지도는 중국에서 열리지 않아 쓸 수 없습니다." },
    { key: "linkUrl", label: "외부 링크 (선택 · 홈페이지·상세페이지)", kind: "url", hint: LINK_HINT },
    { key: "sort", label: "정렬 순서 (작을수록 앞)", kind: "int", admin: true },
  ],
};

const DEFAULTS: Record<ContentType, Record<string, string>> = {
  SHOP_ITEM: { cat: "living", cond: "USED", price: "", stock: "1", linkUrl: "", official: "false", authCertified: "false", sellerType: "PLATFORM", sellerId: "", sort: "0" },
  TOUR: { area: "", mapUrl: "", staffName: "", wechatId: "", linkUrl: "", agencyId: "", sort: "0" },
  TRAVEL_PRODUCT: { tourId: "", price: "", unit: "per_person", days: "", minPeople: "", capacity: "", linkUrl: "", agencyId: "", sort: "0" },
  PARTNER: { name: "", category: "food", area: "", phone: "", wechatId: "", couponCode: "", mapUrl: "", linkUrl: "", sort: "0" },
};

class FormErr extends Error {}

function valsOf(type: ContentType, c: StaffContent | null): Record<string, string> {
  const out = { ...DEFAULTS[type] };
  if (!c) return out;
  const r = c as unknown as Record<string, unknown>;
  for (const f of FIELDS[type]) {
    const v = r[f.key];
    out[f.key] = v === null || v === undefined ? "" : String(v);
  }
  return out;
}

function toApi(f: FieldDef, v: string): unknown {
  const s = v.trim();
  switch (f.kind) {
    case "money": {
      const d = s.replace(/[,\s]/g, "");
      if (!d) return null;
      if (!/^\d{1,15}$/.test(d)) throw new FormErr(`${f.label}: 숫자(원)만 입력하세요.`);
      return Number(d);
    }
    case "int":
      if (!s) return f.key === "stock" || f.key === "sort" ? 0 : null;
      if (!/^-?\d{1,5}$/.test(s)) throw new FormErr(`${f.label}: 정수를 입력하세요.`);
      return Number(s);
    case "bool":
      return s === "true";
    case "select":
      if (f.key === "sellerId" || f.key === "agencyId" || f.key === "tourId") return s || null;
      return s;
    default:
      return s;
  }
}

interface KoVals { title: string; desc: string; tags: string; extra: Record<string, string> }
const koOf = (c: StaffContent | null): KoVals => ({
  title: c?.i18n.ko?.title ?? "", desc: c?.i18n.ko?.desc ?? "", tags: (c?.i18n.ko?.tags ?? []).join(", "), extra: { ...(c?.i18n.ko?.extra ?? {}) },
});

/** Editor for /admin/content/:slug/:id (id "new" = create). */
export function ContentEditor({ slug, id }: { slug: ContentSlug; id: string }) {
  const me = useMe();
  const [item, setItem] = useState<StaffContent | null>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  const isNew = id === "new";
  useEffect(() => {
    if (isNew) return;
    let live = true;
    api<StaffContent>(`/api/content/${slug}/${id}`).then((d) => live && setItem(d), (e) => live && setLoadErr(e));
    return () => {
      live = false;
    };
  }, [slug, id, isNew]);

  if (!contentSlugsFor(me.role).includes(slug)) return <div className="empty" role="alert">이 계정은 {CONTENT_TYPE_KO[slug]}을(를) 관리하지 않습니다.</div>;
  if (isNew && !canCreate(me, slug)) return <div className="empty" role="alert">이 계정은 새 {CONTENT_TYPE_KO[slug]}을(를) 등록할 수 없습니다.</div>;
  if (loadErr) return (<><p><Link className="mini" href={`/admin/content/${slug}`}>← 목록</Link></p><ErrorBox error={loadErr} /></>);
  if (!isNew && !item) return <div className="empty" role="status">불러오는 중…</div>;
  return (
    <FlashProvider>
      <Body key={item?.updatedAt ?? "new"} slug={slug} item={item} onChange={setItem} />
    </FlashProvider>
  );
}

function Body({ slug, item, onChange }: { slug: ContentSlug; item: StaffContent | null; onChange: (c: StaffContent) => void }) {
  const me = useMe();
  const router = useRouter();
  const type = CONTENT_SLUGS[slug]!;
  const admin = me.permissions.includes("content:manage");
  const interpreter = me.role === "INTERPRETER";
  const canWrite = !interpreter && (admin || !!item || canCreate(me, slug));
  const init = useMemo(() => valsOf(type, item), [type, item]);
  const initKo = useMemo(() => koOf(item), [item]);
  const [vals, setVals] = useState(init);
  const [ko, setKo] = useState(initKo);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useFlash("content");
  const [warn, setWarn] = useFlash("content-warn");
  const [agencies, setAgencies] = useState<{ id: string; name: string }[]>([]);
  const [tours, setTours] = useState<{ id: string; titleKo: string | null; agencyId: string | null }[]>([]);
  const [sellers, setSellers] = useState<{ id: string; name: string | null; email: string | null }[]>([]);
  const extraDefs = CONTENT_EXTRA_FIELDS[type];
  const fields = FIELDS[type].filter((f) => !(f.admin && !admin && !item)).filter((f) => !(f.key === "sellerId" && vals.sellerType !== "SELLER"));

  useEffect(() => {
    if (admin && (type === "TOUR" || type === "TRAVEL_PRODUCT")) api<{ items: { id: string; name: string }[] }>("/api/admin/agencies").then((d) => setAgencies(d.items), () => {});
    if (type === "TRAVEL_PRODUCT") api<{ items: { id: string; titleKo: string | null; agencyId: string | null }[] }>("/api/content/tours?take=100").then((d) => setTours(d.items), () => {});
  }, [admin, type]);
  useEffect(() => {
    if (admin && type === "SHOP_ITEM" && vals.sellerType === "SELLER" && !sellers.length)
      api<{ items: { id: string; name: string | null; email: string | null }[] }>("/api/admin/users?role=SELLER").then((d) => setSellers(d.items), () => {});
  }, [admin, type, vals.sellerType, sellers.length]);

  const newOnly = type === "SHOP_ITEM" && isNewOnlyCategory(vals.cat);
  const optionsFor = (f: FieldDef): [string, string][] => {
    // 화장품·건강보조식품: 새 상품만 (the server refuses USED — 2026-12-09 owner decision)
    if (f.key === "cond" && newOnly) return [["NEW", ITEM_CONDITIONS.NEW.ko]];
    if (f.options) return f.options;
    if (f.key === "agencyId") {
      const list: [string, string][] = agencies.map((a) => [a.id, a.name]);
      if (vals.agencyId && !list.some(([k]) => k === vals.agencyId)) list.push([vals.agencyId, vals.agencyId]);
      return [["", type === "TOUR" ? "플랫폼 (여행사 없음)" : "선택"], ...list];
    }
    if (f.key === "tourId") {
      const list: [string, string][] = tours.map((t) => [t.id, t.titleKo || t.id]);
      if (vals.tourId && !list.some(([k]) => k === vals.tourId)) list.push([vals.tourId, vals.tourId]);
      return [["", "연결 안 함"], ...list];
    }
    if (f.key === "sellerId") {
      const list: [string, string][] = sellers.map((u) => [u.id, `${u.name ?? ""} ${u.email ?? ""}`.trim()]);
      if (vals.sellerId && !list.some(([k]) => k === vals.sellerId)) list.push([vals.sellerId, vals.sellerId]);
      return [["", "선택"], ...list];
    }
    return [];
  };

  const used = type === "SHOP_ITEM" && vals.cond === "USED";
  const defectMissing = used && !ko.extra.defect?.trim();

  async function save() {
    setErr(null);
    setOk(null);
    setWarn(null);
    if (newOnly && vals.cond === "USED") return setErr(new FormErr(`${SHOP_CATEGORIES.beauty.ko} 분류는 새 상품만 등록할 수 있습니다. 상태를 '새 상품'으로 바꾸세요.`));
    if (defectMissing) return setErr(new FormErr("중고 상품은 하자 설명을 입력해야 합니다. 하자가 없으면 '없음'이라고 적어 주세요."));
    const body: Record<string, unknown> = {};
    try {
      for (const f of fields) {
        if (f.admin && !admin) continue;
        if (item && vals[f.key] === init[f.key]) continue;
        const v = toApi(f, vals[f.key] ?? "");
        if (f.required && (v === null || v === "")) throw new FormErr(`${f.label}을(를) 입력하세요.`);
        if (!item && (v === null || v === "") && !f.required) continue;
        body[f.key] = v;
      }
      if (type === "TRAVEL_PRODUCT") {
        const mn = Number(vals.minPeople || 0), cp = Number(vals.capacity || 0);
        if (mn && cp && mn > cp) throw new FormErr("최소 인원이 최대 인원보다 큽니다.");
      }
    } catch (e) {
      return setErr(e);
    }
    const tagList = ko.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    if (tagList.length > 8) return setErr(new FormErr("태그는 8개까지 입력할 수 있습니다."));
    const koPatch: Record<string, unknown> = {};
    if (ko.title !== initKo.title) koPatch.title = ko.title.trim();
    if (ko.desc !== initKo.desc) koPatch.desc = ko.desc;
    if (tagList.join("\u0000") !== initKo.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean).join("\u0000")) koPatch.tags = tagList;
    const ex: Record<string, string | null> = {};
    for (const f of extraDefs) if ((ko.extra[f.key] ?? "") !== (initKo.extra[f.key] ?? "")) ex[f.key] = ko.extra[f.key]?.trim() || null;
    if (Object.keys(ex).length) koPatch.extra = ex;
    if (Object.keys(koPatch).length) body.ko = koPatch;
    if (item && !Object.keys(body).length) return setOk("바뀐 내용이 없습니다.");
    setBusy(true);
    try {
      if (!item) {
        const r = await api<{ item: StaffContent; warnings: string[] }>(`/api/content/${slug}`, { method: "POST", json: body });
        router.replace(`/admin/content/${slug}/${r.item.id}?new=1`);
        return;
      }
      const before = item.status;
      const r = await api<{ item: StaffContent; warnings: string[] }>(`/api/content/${slug}/${item.id}`, { method: "PATCH", json: body });
      setBusy(false);
      if (r.warnings.length) setWarn(warnsText(r.warnings));
      setOk(r.item.status !== before ? `저장했습니다. 공개된 내용을 고쳐 다시 승인 대기(${STATUS_KO[r.item.status]})로 바뀌었습니다.` : "저장했습니다.");
      onChange(r.item);
    } catch (e) {
      setBusy(false);
      setErr(e);
    }
  }

  const title = item?.i18n.ko?.title || item?.i18n["zh-CN"]?.title || (item ? "(제목 없음)" : `새 ${CONTENT_TYPE_KO[slug]}`);
  const dis = !canWrite;

  function input(f: FieldDef) {
    const id = `cf-${f.key}`;
    const ro = dis || (f.admin && !admin);
    const v = vals[f.key] ?? "";
    // choosing a new-only category switches the condition to 새 상품 at once
    const set = (x: string) => setVals((s) => ({ ...s, [f.key]: x, ...(type === "SHOP_ITEM" && f.key === "cat" && isNewOnlyCategory(x) ? { cond: "NEW" } : {}) }));
    const hint = f.key === "cond" && newOnly ? `${SHOP_CATEGORIES.beauty.ko} 분류는 새 정품만 판매합니다 (중고 등록 불가).` : f.hint;
    const lbl = (
      <>
        {f.label}
        {f.required ? " *" : ""}
        {f.admin && !admin ? <span className="lock">운영자 전용</span> : null}
      </>
    );
    if (f.kind === "bool")
      return (
        <label key={f.key} className="chkrow" htmlFor={id}>
          <input id={id} type="checkbox" checked={v === "true"} disabled={ro} onChange={(e) => set(String(e.target.checked))} />
          <span>{lbl}{f.hint && <span className="fine" style={{ display: "block" }}>{f.hint}</span>}</span>
        </label>
      );
    return (
      <label key={f.key} htmlFor={id}>
        {lbl}
        {f.kind === "select" ? (
          <select id={id} value={v} disabled={ro} onChange={(e) => set(e.target.value)} aria-describedby={hint ? `${id}-h` : undefined}>
            {optionsFor(f).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
          </select>
        ) : (
          <input
            id={id} value={v} disabled={ro} maxLength={f.max ?? (f.kind === "url" ? 500 : 20)} inputMode={f.kind === "money" || f.kind === "int" ? "numeric" : f.kind === "url" ? "url" : undefined}
            type={f.kind === "url" ? "url" : "text"} onChange={(e) => set(e.target.value)} aria-describedby={hint ? `${id}-h` : undefined}
          />
        )}
        {f.kind === "money" && v && /^\d+$/.test(v.replace(/[,\s]/g, "")) && <span className="fine">{formatWon(Number(v.replace(/[,\s]/g, "")))}</span>}
        {hint && <span className="fine" id={`${id}-h`}>{hint}</span>}
      </label>
    );
  }

  return (
    <>
      <p style={{ margin: "0 0 10px" }}><Link className="mini" href={`/admin/content/${slug}`}>← {CONTENT_TYPE_KO[slug]} 목록</Link></p>
      <div className="row" style={{ alignItems: "start", marginBottom: 10 }}>
        <div>
          <h1 style={{ fontSize: 20, margin: "0 0 6px" }}>{title}</h1>
          {item && (
            <div className="badges">
              <span className={`bd ${item.status}`}>{STATUS_KO[item.status]}</span>
              <span className="bd" translate="no">{item.id}</span>
              <span className="bd">수정 {fmtDateTime(item.updatedAt)}</span>
            </div>
          )}
        </div>
      </div>

      {item && <StatusPanel slug={slug} item={item} onChange={onChange} />}

      <section className="asec" aria-labelledby="c-fields">
        <h2 id="c-fields">{CONTENT_TYPE_KO[slug]} 정보</h2>
        {interpreter && <p className="fine">통역원은 번역만 수정할 수 있습니다 (보기 전용).</p>}
        <div className="grid2">{fields.map(input)}</div>
      </section>

      <section className="asec" aria-labelledby="c-ko">
        <h2 id="c-ko">한국어 원문 <span className="lock">중국어는 자동 번역 후 통역원 검수</span></h2>
        <div style={{ display: "grid", gap: 10 }}>
          <label htmlFor="ck-title">{type === "PARTNER" ? "상점 이름(고객 화면 제목)" : "제목"} *<input id="ck-title" maxLength={100} value={ko.title} disabled={dis} onChange={(e) => setKo({ ...ko, title: e.target.value })} /></label>
          <label htmlFor="ck-desc">소개<textarea id="ck-desc" rows={5} maxLength={3000} value={ko.desc} disabled={dis} onChange={(e) => setKo({ ...ko, desc: e.target.value })} /></label>
          <label htmlFor="ck-tags">태그 (쉼표로 구분, 8개까지)<input id="ck-tags" value={ko.tags} disabled={dis} onChange={(e) => setKo({ ...ko, tags: e.target.value })} /></label>
          {extraDefs.map((f) => {
            const req = f.key === "defect" && used;
            const miss = req && !ko.extra.defect?.trim();
            return (
              <label key={f.key} htmlFor={`ck-x-${f.key}`} style={miss ? { color: "var(--errInk)" } : undefined}>
                {f.ko}{req ? " * (중고 필수 · 하자가 없으면 '없음')" : f.key === "defect" ? " (중고 상품만 표시)" : ""}
                <textarea
                  id={`ck-x-${f.key}`} rows={f.max > 200 ? 4 : 2} maxLength={f.max} value={ko.extra[f.key] ?? ""} disabled={dis} aria-invalid={miss || undefined}
                  onChange={(e) => setKo({ ...ko, extra: { ...ko.extra, [f.key]: e.target.value } })}
                />
              </label>
            );
          })}
        </div>
        <p className="fine">한국어를 바꾸면 중국어 자동 번역 초안이 다시 만들어지고, 통역원이 확인한 번역만 고객에게 보입니다.</p>
      </section>

      {canWrite && (
        <section className="asec" style={{ position: "sticky", bottom: 0, zIndex: 5 }}>
          <div className="acts-row">
            <button className="mini pri" onClick={save} disabled={busy} style={{ minWidth: 120 }}>{busy ? "저장 중…" : item ? "저장" : "등록 (작성 중으로 저장)"}</button>
            {ok && <span className="msg-ok" role="status">{ok}</span>}
          </div>
          {warn && <div className="missing" role="alert">{warn}</div>}
          <ErrorBox error={err} />
        </section>
      )}

      {!item && <p className="fine">먼저 등록하면 사진·동영상, 번역, 수수료 배분을 입력할 수 있습니다.</p>}
      {item && <ContentMedia item={item} slug={slug} canEdit={canWrite} onChange={onChange} />}
      {item && (item.canEditTranslations || item.i18n["zh-CN"]) && <ContentTranslation item={item} slug={slug} onChange={onChange} />}
      {item?.feeSplitUrl && !interpreter && <FeeSplitPanel url={item.feeSplitUrl} canWrite={me.permissions.includes("feesplit:write")} />}
    </>
  );
}

/** status + actions: 승인 요청 / 되돌리기 (owner) · 승인 / 반려(사유) / 숨김 / 다시 공개 (ADMIN) */
function StatusPanel({ slug, item, onChange }: { slug: string; item: StaffContent; onChange: (c: StaffContent) => void }) {
  const me = useMe();
  const admin = item.canApprove;
  const owner = !admin && me.role !== "INTERPRETER";
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useFlash("content-status");
  const act = useCallback(
    async (action: string, msg: string) => {
      setErr(null);
      setOk(null);
      if (action === "reject" && !reason.trim()) return setErr(new FormErr("반려 사유를 입력하세요."));
      if (action === "withdraw" && item.status === "approved" && !window.confirm("공개를 내리고 작성 중으로 되돌릴까요? 고객 화면에서 사라집니다.")) return;
      setBusy(true);
      try {
        const next = await api<StaffContent>(`/api/content/${slug}/${item.id}/transition`, { method: "POST", json: { action, ...(action === "reject" ? { reason: reason.trim() } : {}) } });
        setOk(msg);
        onChange(next);
      } catch (e) {
        setErr(e);
        setBusy(false);
      }
    },
    [slug, item.id, item.status, reason, onChange, setOk],
  );
  const s = item.status;
  return (
    <section className="asec" aria-labelledby="c-status">
      <h2 id="c-status">공개 상태 · {STATUS_KO[s]}</h2>
      {item.rejectReason && s === "draft" && <div className="missing" role="note"><b>반려 사유</b><div>{item.rejectReason}</div></div>}
      {s === "pending" && <p className="fine" style={{ marginTop: 0 }}>운영자 승인을 기다리는 중입니다{item.submittedAt ? ` (요청 ${fmtDateTime(item.submittedAt)})` : ""}.</p>}
      {s === "approved" && <p className="fine" style={{ marginTop: 0 }}>고객 화면에 공개 중입니다{item.approvedAt ? ` (승인 ${fmtDateTime(item.approvedAt)})` : ""}. 번역이 &lsquo;공개&rsquo;인 언어에만 나옵니다.</p>}
      <MissingList items={item.missing} title="공개(승인) 전에 필요한 항목" live={false} />
      <div className="acts-row">
        {owner && s === "draft" && <button className="mini acc" disabled={busy} onClick={() => act("submit", "승인을 요청했습니다. 운영자가 확인하면 공개됩니다.")}>승인 요청</button>}
        {admin && (s === "draft" || s === "pending") && <button className="mini acc" disabled={busy} onClick={() => act("approve", "승인했습니다. 고객 화면에 공개됩니다.")}>승인 (공개)</button>}
        {admin && s === "approved" && <button className="mini" disabled={busy} onClick={() => act("hide", "숨겼습니다.")}>숨김</button>}
        {admin && s === "hidden" && <button className="mini pri" disabled={busy} onClick={() => act("unhide", "다시 공개했습니다.")}>다시 공개</button>}
        {(owner || admin) && me.role !== "INTERPRETER" && s !== "draft" && <button className="mini" disabled={busy} onClick={() => act("withdraw", "작성 중으로 되돌렸습니다.")}>{s === "pending" ? "승인 요청 취소" : "작성 중으로 되돌리기"}</button>}
      </div>
      {admin && s === "pending" && (
        <div className="acts-row" style={{ marginTop: 10, alignItems: "end" }}>
          <label htmlFor="c-reject" style={{ flex: "1 1 260px" }}>
            반려 사유
            <input id="c-reject" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="예: 하자 사진을 추가해 주세요" />
          </label>
          <button className="mini" disabled={busy} onClick={() => act("reject", "반려했습니다. 작성자에게 사유가 보입니다.")}>반려</button>
        </div>
      )}
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      <ErrorBox error={err} />
    </section>
  );
}
