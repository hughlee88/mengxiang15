"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CONTENT_EXTRA_FIELDS, CONTENT_SLUGS, ITEM_CONDITIONS, PARTNER_AREAS, PARTNER_CATEGORIES, SHOP_CATEGORIES, TOUR_AREAS, TRAVEL_UNITS, isNewOnlyCategory,
  type ContentType,
} from "@/lib/content-fields";
import { formatWon } from "@/lib/money";
import type { toStaffContent } from "@/server/content/serialize";
import { formatPoint, parseCoordinates, toLatLng, type LatLng } from "@/lib/geo";
import { api } from "./api";
import { CoordsField, type CoordsStatus } from "./CoordsField";
import { ContentMedia } from "./ContentMedia";
import { ContentTranslation } from "./ContentTranslation";
import { clearFormDraft, restoreFormDraft, saveFormDraft } from "./form-draft";
import { useUnsavedGuard } from "./useUnsavedGuard";
import { ErrorBox, MissingList } from "./ErrorBox";
import { FeeSplitPanel } from "./FeeSplitPanel";
import { warnsText } from "./warnings";
import { FlashProvider, useFlash } from "./flash";
import { CONTENT_TYPE_KO, STATUS_KO, contentSlugsFor, fmtDateTime, type ContentSlug } from "./labels";
import { canCreate } from "./ContentList";
import { useMe } from "./StaffShell";

export type StaffContent = ReturnType<typeof toStaffContent>;

type Kind = "text" | "money" | "int" | "select" | "bool" | "url" | "coords";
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
    { key: "sellerType", label: "판매 주체", kind: "select", options: [["PLATFORM", "플랫폼"], ["SELLER", "직접 판매자(제휴 판매자)"]], admin: true },
    { key: "sellerId", label: "판매자 계정", kind: "select", admin: true },
    { key: "sort", label: "정렬 순서 (작을수록 앞)", kind: "int", admin: true },
  ],
  TOUR: [
    { key: "area", label: "지역", kind: "select", options: [["", "선택 안 함"], ...opts(TOUR_AREAS)] },
    { key: "location", label: "지도 좌표", kind: "coords" },
    { key: "mapUrl", label: "지도 링크 (선택 · 네이버·카카오·Amap 등 https)", kind: "url", hint: "Google 지도는 중국에서 열리지 않아 쓸 수 없습니다. 좌표를 넣으면 고객 화면에 '기타 지도 링크'로 표시됩니다." },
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
    { key: "location", label: "지도 좌표", kind: "coords" },
    { key: "mapUrl", label: "지도 링크 (선택 · https)", kind: "url", hint: "Google 지도는 중국에서 열리지 않아 쓸 수 없습니다. 좌표를 넣으면 고객 화면에 '기타 지도 링크'로 표시됩니다." },
    { key: "linkUrl", label: "외부 링크 (선택 · 홈페이지·상세페이지)", kind: "url", hint: LINK_HINT },
    { key: "sort", label: "정렬 순서 (작을수록 앞)", kind: "int", admin: true },
  ],
};

const DEFAULTS: Record<ContentType, Record<string, string>> = {
  SHOP_ITEM: { cat: "living", cond: "USED", price: "", stock: "1", linkUrl: "", official: "false", authCertified: "false", sellerType: "PLATFORM", sellerId: "", sort: "0", purchase: "", unitCost: "" },
  TOUR: { area: "", location: "", mapUrl: "", staffName: "", wechatId: "", linkUrl: "", agencyId: "", sort: "0" },
  TRAVEL_PRODUCT: { tourId: "", price: "", unit: "per_person", days: "", minPeople: "", capacity: "", linkUrl: "", agencyId: "", sort: "0" },
  PARTNER: { name: "", category: "food", area: "", phone: "", wechatId: "", couponCode: "", location: "", mapUrl: "", linkUrl: "", sort: "0" },
};

class FormErr extends Error {}

const AUTH_CERT_NOTE = "감정서(정품 증빙) 사진을 상품 사진과 함께 올리거나 운영자에게 보내 주세요. 운영자가 확인하면 표시됩니다.";

/** 판매 방식 select value: "" = 매입처 미입력, OWN_STOCK_KEY = 플랫폼 자체 재고, otherwise a shop supplier id */
const OWN_STOCK_KEY = "__own_stock__";

function valsOf(type: ContentType, c: StaffContent | null): Record<string, string> {
  const out = { ...DEFAULTS[type] };
  if (!c) {
    // "대신 상품 등록" from 상품공급자·판매자: /admin/content/shop-items/new?seller=<user id>
    const seller = type === "SHOP_ITEM" && typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("seller") : null;
    if (seller) Object.assign(out, { sellerType: "SELLER", sellerId: seller, official: "false" });
    return out;
  }
  const r = c as unknown as Record<string, unknown>;
  for (const f of FIELDS[type]) {
    const v = r[f.key];
    out[f.key] = f.kind === "coords" ? formatPoint(v as LatLng | null) : v === null || v === undefined ? "" : String(v);
  }
  // 플랫폼 매입 상품 (ADMIN only — the server sends `purchase` to ADMIN only)
  const p = (r.purchase ?? null) as { source: string | null; shopSupplierId: string | null; unitCost: number | null } | null;
  if (p) {
    out.purchase = p.source === "OWN_STOCK" ? OWN_STOCK_KEY : (p.shopSupplierId ?? "");
    out.unitCost = p.unitCost === null ? "" : String(p.unitCost);
  }
  return out;
}

/** money input → number | null (FormErr on bad input) */
function moneyVal(label: string, v: string): number | null {
  const d = v.replace(/[,\s]/g, "");
  if (!d) return null;
  if (!/^\d{1,15}$/.test(d)) throw new FormErr(`${label}: 숫자(원)만 입력하세요.`);
  return Number(d);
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
    case "coords": {
      const r = parseCoordinates(s);
      if (!r.ok) throw new FormErr(`${f.label}: ${r.error}`);
      return r.value ? toLatLng(r.value) : null;
    }
    case "select":
      if (f.key === "sellerId" || f.key === "agencyId" || f.key === "tourId") return s || null;
      return s;
    default:
      return s;
  }
}

interface KoVals { title: string; desc: string; tags: string; extra: Record<string, string> }
/** every extra item of the type is present (empty = ""), so unsaved-change detection and the device draft see them */
const koOf = (type: ContentType, c: StaffContent | null): KoVals => ({
  title: c?.i18n.ko?.title ?? "", desc: c?.i18n.ko?.desc ?? "", tags: (c?.i18n.ko?.tags ?? []).join(", "),
  extra: { ...Object.fromEntries(CONTENT_EXTRA_FIELDS[type].map((f) => [f.key, ""])), ...(c?.i18n.ko?.extra ?? {}) },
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
  const initKo = useMemo(() => koOf(type, item), [type, item]);
  // unsaved input kept on this device comes back (left the screen / page reloaded / remounted) — see form-draft.ts
  const draftKey = `content.${slug}.${item?.id ?? "new"}`;
  const [first] = useState(() => restoreFormDraft(draftKey, { vals: init, ko: initKo }));
  const [vals, setVals] = useState(first.state.vals);
  const [ko, setKo] = useState(first.state.ko);
  const [restoredCount, setRestoredCount] = useState(first.restored);
  const dirty = JSON.stringify(vals) !== JSON.stringify(init) || JSON.stringify(ko) !== JSON.stringify(initKo);
  useEffect(() => {
    if (dirty) saveFormDraft(draftKey, { vals: init, ko: initKo }, { vals, ko });
    else clearFormDraft(draftKey);
  }, [dirty, draftKey, vals, ko, init, initKo]);
  function discardRestored() {
    clearFormDraft(draftKey);
    setVals(init);
    setKo(initKo);
    setRestoredCount(0);
  }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useFlash("content");
  const [warn, setWarn] = useFlash("content-warn");
  const [agencies, setAgencies] = useState<{ id: string; name: string }[]>([]);
  const [tours, setTours] = useState<{ id: string; titleKo: string | null; agencyId: string | null }[]>([]);
  const [sellers, setSellers] = useState<{ id: string; name: string | null; email: string | null }[]>([]);
  const [suppliers, setSuppliers] = useState<{ id: string; name: string; active: boolean }[]>([]);
  const extraDefs = CONTENT_EXTRA_FIELDS[type];
  /** ADMIN shop items: 판매 주체 / 판매자 / 매입 are edited in the '판매 방식' section instead of the field grid */
  const salesMode = admin && type === "SHOP_ITEM";
  // suppliers (판매자·여행사·광고주) and interpreters: ADMIN-only fields are not shown at all (they cannot change them, and
  // values like the seller / agency account id mean nothing to them) — except the Korean shop name of a partner page
  const fields = FIELDS[type]
    .filter((f) => !(f.admin && !admin && (!item || f.key !== "name")))
    .filter((f) => !(f.key === "sellerId" && vals.sellerType !== "SELLER"))
    .filter((f) => !(salesMode && (f.key === "sellerType" || f.key === "sellerId")));

  // "대신 상품 등록" (?seller=<id>) also when this new-item page was opened before without it: pages stay mounted
  // while hidden, so the initial state above is not computed again — effects do run again each time the page shows.
  // Opened later as a plain new item (no ?seller) → drop a seller preset that is still unchanged.
  const sellerPreset = useRef<string | null>(null);
  useEffect(() => {
    if (item || type !== "SHOP_ITEM") return;
    const seller = new URLSearchParams(window.location.search).get("seller");
    const h = setTimeout(() => {
      if (seller) {
        sellerPreset.current = seller;
        setVals((v) => (v.sellerType === "SELLER" && v.sellerId === seller ? v : { ...v, sellerType: "SELLER", sellerId: seller, official: "false" }));
      } else if (sellerPreset.current) {
        const was = sellerPreset.current;
        sellerPreset.current = null;
        setVals((v) => (v.sellerType === "SELLER" && v.sellerId === was ? { ...v, sellerType: DEFAULTS.SHOP_ITEM.sellerType!, sellerId: "" } : v));
      }
    }, 0);
    return () => clearTimeout(h);
  }, [item, type]);
  useEffect(() => {
    if (admin && (type === "TOUR" || type === "TRAVEL_PRODUCT")) api<{ items: { id: string; name: string }[] }>("/api/admin/agencies").then((d) => setAgencies(d.items), () => {});
    if (type === "TRAVEL_PRODUCT") api<{ items: { id: string; titleKo: string | null; agencyId: string | null }[] }>("/api/content/tours?take=100").then((d) => setTours(d.items), () => {});
  }, [admin, type]);
  useEffect(() => {
    if (salesMode) api<{ items: { id: string; name: string; active: boolean }[] }>("/api/admin/shop-suppliers").then((d) => setSuppliers(d.items), () => {});
  }, [salesMode]);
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

  /** 판매 방식 changes (ADMIN shop items): sellerType / sellerId, or the purchase source / supplier / cost */
  function salesModeBody(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const platform = vals.sellerType === "PLATFORM";
    if (!platform && !vals.sellerId) throw new FormErr("직접 판매자 상품은 판매자 계정을 선택하세요.");
    if (!item || vals.sellerType !== init.sellerType) out.sellerType = vals.sellerType;
    if (!platform && (!item || vals.sellerId !== init.sellerId)) out.sellerId = vals.sellerId;
    if (!platform) return out;
    const cost = moneyVal("매입가", vals.unitCost ?? "");
    if (cost !== null && !vals.purchase) throw new FormErr("매입가를 넣으려면 매입처(상품 공급자 또는 플랫폼 자체 재고)를 고르세요.");
    const price = moneyVal("판매가", vals.price ?? "");
    if (cost !== null && !(price && price > 0)) throw new FormErr("매입가를 넣은 상품은 판매가가 0원보다 커야 합니다.");
    const changed = !item || vals.purchase !== init.purchase || vals.unitCost !== init.unitCost || vals.sellerType !== init.sellerType;
    if (changed) {
      out.purchaseSource = vals.purchase === OWN_STOCK_KEY ? "OWN_STOCK" : vals.purchase ? "SUPPLIER" : null;
      out.shopSupplierId = vals.purchase && vals.purchase !== OWN_STOCK_KEY ? vals.purchase : null;
      out.unitCost = cost;
    }
    return out;
  }

  const used = type === "SHOP_ITEM" && vals.cond === "USED";
  const defectMissing = used && !ko.extra.defect?.trim();

  /** true when everything is saved (or there was nothing to save) */
  async function save(): Promise<boolean> {
    const fail = (e: unknown) => {
      setErr(e);
      return false;
    };
    setErr(null);
    setOk(null);
    setWarn(null);
    if (newOnly && vals.cond === "USED") return fail(new FormErr(`${SHOP_CATEGORIES.beauty.ko} 분류는 새 상품만 등록할 수 있습니다. 상태를 '새 상품'으로 바꾸세요.`));
    if (defectMissing) return fail(new FormErr("중고 상품은 하자 설명을 입력해야 합니다. 하자가 없으면 '없음'이라고 적어 주세요."));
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
      if (salesMode) Object.assign(body, salesModeBody());
    } catch (e) {
      return fail(e);
    }
    const tagList = ko.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    if (tagList.length > 8) return fail(new FormErr("태그는 8개까지 입력할 수 있습니다."));
    const koPatch: Record<string, unknown> = {};
    if (ko.title !== initKo.title) koPatch.title = ko.title.trim();
    if (ko.desc !== initKo.desc) koPatch.desc = ko.desc;
    if (tagList.join("\u0000") !== initKo.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean).join("\u0000")) koPatch.tags = tagList;
    const ex: Record<string, string | null> = {};
    for (const f of extraDefs) if ((ko.extra[f.key] ?? "") !== (initKo.extra[f.key] ?? "")) ex[f.key] = ko.extra[f.key]?.trim() || null;
    if (Object.keys(ex).length) koPatch.extra = ex;
    if (Object.keys(koPatch).length) body.ko = koPatch;
    if (item && !Object.keys(body).length) {
      clearFormDraft(draftKey);
      setOk("바뀐 내용이 없습니다.");
      return true;
    }
    setBusy(true);
    try {
      if (!item) {
        const r = await api<{ item: StaffContent; warnings: string[] }>(`/api/content/${slug}`, { method: "POST", json: body });
        // empty the "new" form before leaving it: the app keeps this screen in memory, and the next
        // '새 … 등록' must start blank (it showed the item just registered → risk of registering it twice)
        clearFormDraft(draftKey);
        setVals(init);
        setKo(initKo);
        setBusy(false);
        router.replace(`/admin/content/${slug}/${r.item.id}?new=1`);
        return true;
      }
      const before = item.status;
      const r = await api<{ item: StaffContent; warnings: string[] }>(`/api/content/${slug}/${item.id}`, { method: "PATCH", json: body });
      setBusy(false);
      if (r.warnings.length) setWarn(warnsText(r.warnings));
      setOk(r.item.status !== before ? `저장했습니다. 공개된 내용을 고쳐 다시 승인 대기(${STATUS_KO[r.item.status]})로 바뀌었습니다.` : "저장했습니다.");
      clearFormDraft(draftKey);
      onChange(r.item);
      return true;
    } catch (e) {
      setBusy(false);
      return fail(e);
    }
  }
  // leaving with unsaved input: browser close/reload prompt + "저장하고 이동할까요?" for in-app links
  useUnsavedGuard(dirty, () => save());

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
    if (f.kind === "coords")
      return (
        <div key={f.key} style={{ gridColumn: "1 / -1" }}>
          <CoordsField
            id={id} value={v} disabled={ro} name={ko.title || "위치"} onChange={set} status={(item as { coordsStatus?: CoordsStatus } | null)?.coordsStatus} initial={item ? init[f.key] : undefined}
            note="비워 두면 한국어 주소로 자동으로 찾습니다. 고객 화면에 이 위치가 그대로 표시되고, 고객이 Amap(高德)·바이두·네이버·카카오 지도로 열 수 있습니다."
          />
        </div>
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
              {admin && <span className="bd" translate="no">{item.id}</span>}
              <span className="bd">수정 {fmtDateTime(item.updatedAt)}</span>
            </div>
          )}
        </div>
      </div>

      {restoredCount > 0 && dirty && (
        <div className="newmsg" role="status">
          <b>저장하지 않았던 입력 {restoredCount}개를 되살렸습니다.</b> 내용을 확인한 뒤 아래 &lsquo;{item ? "저장" : "등록"}&rsquo;을 누르세요.
          <div className="acts-row" style={{ marginTop: 6 }}>
            <button className="mini" type="button" onClick={() => { if (window.confirm("되살린 입력을 버리고 저장된 내용으로 돌아갈까요?")) discardRestored(); }}>되살린 입력 버리기</button>
          </div>
        </div>
      )}

      {item && <StatusPanel slug={slug} item={item} onChange={onChange} dirty={dirty} />}

      <section className="asec" aria-labelledby="c-fields">
        <h2 id="c-fields">{CONTENT_TYPE_KO[slug]} 정보</h2>
        {interpreter && <p className="fine">통역원은 번역만 수정할 수 있습니다 (보기 전용).</p>}
        <div className="grid2">{fields.map(input)}</div>
      </section>

      {salesMode && (
        <SalesModeSection
          vals={vals}
          setVals={setVals}
          disabled={dis}
          sellers={sellers}
          suppliers={suppliers}
          savedFlag={item && "purchase" in item ? (item.purchase?.flag ?? null) : null}
        />
      )}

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
            <button className="mini pri" onClick={() => void save()} disabled={busy} style={{ minWidth: 120 }}>{busy ? "저장 중…" : item ? "저장" : "등록 (작성 중으로 저장)"}</button>
            {dirty && !busy && <span className="fine" role="status">저장하지 않은 변경이 있습니다</span>}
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
/** dirty: the form below has unsaved edits → 승인 요청 / 승인 wait for a save (they would act on the saved version) */
function StatusPanel({ slug, item, onChange, dirty }: { slug: string; item: StaffContent; onChange: (c: StaffContent) => void; dirty: boolean }) {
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
  /** what the owner must fill before 승인 요청 (server: SUBMIT_INCOMPLETE) vs what only the operator can confirm */
  const mustFill = item.missing.filter((m) => !m.operatorOnly);
  const operatorItems = item.missing.filter((m) => m.operatorOnly);
  return (
    <section className="asec" aria-labelledby="c-status">
      <h2 id="c-status">공개 상태 · {STATUS_KO[s]}</h2>
      {item.rejectReason && s === "draft" && <div className="missing" role="note"><b>반려 사유</b><div>{item.rejectReason}</div></div>}
      {s === "pending" && <p className="fine" style={{ marginTop: 0 }}>운영자 승인을 기다리는 중입니다{item.submittedAt ? ` (요청 ${fmtDateTime(item.submittedAt)})` : ""}.</p>}
      {s === "approved" && <p className="fine" style={{ marginTop: 0 }}>고객 화면에 공개 중입니다{item.approvedAt ? ` (승인 ${fmtDateTime(item.approvedAt)})` : ""}. 번역이 &lsquo;공개&rsquo;인 언어에만 나옵니다.</p>}
      {owner ? (
        <>
          <MissingList items={mustFill} title={s === "draft" ? "승인 요청 전에 채워야 할 항목" : "공개(승인) 전에 필요한 항목"} live={false} />
          {operatorItems.length > 0 && (
            <div className="note" role="note">
              <b>운영자가 확인할 항목</b>
              <ul style={{ margin: "4px 0 0" }}>
                {operatorItems.map((m) => (
                  <li key={m.key}>
                    {m.label}
                    {m.key === "authCertified" && <span className="fine" style={{ display: "block" }}>{AUTH_CERT_NOTE}</span>}
                  </li>
                ))}
              </ul>
              <span className="fine">이 항목은 승인 요청을 막지 않습니다.</span>
            </div>
          )}
        </>
      ) : (
        <MissingList items={item.missing} title="공개(승인) 전에 필요한 항목" live={false} />
      )}
      <div className="acts-row">
        {owner && s === "draft" && (
          <button className="mini acc" disabled={busy || dirty || mustFill.length > 0} aria-describedby={dirty ? "c-dirty-h" : mustFill.length ? "c-submit-h" : undefined} onClick={() => act("submit", "승인을 요청했습니다. 운영자가 확인하면 공개됩니다.")}>승인 요청</button>
        )}
        {owner && s === "draft" && mustFill.length > 0 && <span className="fine" id="c-submit-h">위 항목을 채우고 저장하면 승인 요청을 할 수 있습니다.</span>}
        {admin && (s === "draft" || s === "pending") && <button className="mini acc" disabled={busy || dirty} aria-describedby={dirty ? "c-dirty-h" : undefined} onClick={() => act("approve", "승인했습니다. 고객 화면에 공개됩니다.")}>승인 (공개)</button>}
        {admin && s === "approved" && <button className="mini" disabled={busy} onClick={() => act("hide", "숨겼습니다.")}>숨김</button>}
        {admin && s === "hidden" && <button className="mini pri" disabled={busy} onClick={() => act("unhide", "다시 공개했습니다.")}>다시 공개</button>}
        {(owner || admin) && me.role !== "INTERPRETER" && s !== "draft" && <button className="mini" disabled={busy} onClick={() => act("withdraw", "작성 중으로 되돌렸습니다.")}>{s === "pending" ? "승인 요청 취소" : "작성 중으로 되돌리기"}</button>}
      </div>
      {dirty && (s === "draft" || (admin && s === "pending")) && (
        <p className="fine warnt" id="c-dirty-h" style={{ margin: "6px 0 0" }}>아래에 저장하지 않은 변경이 있습니다. 먼저 &lsquo;저장&rsquo;을 누르면 {admin ? "승인" : "승인 요청"}할 수 있습니다.</p>
      )}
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

/**
 * 판매 방식 (ADMIN, shop items — owner decision 2026-12-09):
 *  (a) 직접 판매자 상품: a SELLER account sells it; the platform keeps the fee of the '수수료 배분' table below.
 *  (b) 플랫폼 매입 상품: the platform buys it from a 상품 공급자 (or own stock) at 매입가 and sells it at 판매가.
 *      Live margin = 판매가 − 매입가 (other parties' shares, e.g. a QR store % in the split, would reduce it).
 */
function SalesModeSection({
  vals, setVals, disabled, sellers, suppliers, savedFlag,
}: {
  vals: Record<string, string>;
  setVals: (f: (s: Record<string, string>) => Record<string, string>) => void;
  disabled: boolean;
  sellers: { id: string; name: string | null; email: string | null }[];
  suppliers: { id: string; name: string; active: boolean }[];
  savedFlag: string | null;
}) {
  const platform = vals.sellerType === "PLATFORM";
  const set = (patch: Record<string, string>) => setVals((s) => ({ ...s, ...patch }));
  const digits = (v: string | undefined) => (v ?? "").replace(/[,\s]/g, "");
  const price = /^\d+$/.test(digits(vals.price)) ? Number(digits(vals.price)) : null;
  const cost = /^\d+$/.test(digits(vals.unitCost)) ? Number(digits(vals.unitCost)) : null;
  const margin = price !== null && cost !== null ? price - cost : null;
  const pct = margin !== null && price ? Math.trunc((margin * 1000) / price) / 10 : null;
  const supplierOpts: [string, string][] = suppliers.filter((x) => x.active || x.id === vals.purchase).map((x) => [x.id, x.active ? x.name : `${x.name} (거래 중지)`]);
  if (vals.purchase && vals.purchase !== OWN_STOCK_KEY && !supplierOpts.some(([k]) => k === vals.purchase)) supplierOpts.push([vals.purchase, vals.purchase]);
  const sellerOpts: [string, string][] = sellers.map((u) => [u.id, `${u.name ?? ""} ${u.email ?? ""}`.trim()]);
  if (vals.sellerId && !sellerOpts.some(([k]) => k === vals.sellerId)) sellerOpts.push([vals.sellerId, vals.sellerId]);
  const missing = platform && (!vals.purchase || cost === null);
  return (
    <section className="asec" aria-labelledby="c-sales">
      <h2 id="c-sales">판매 방식 <span className="lock">운영자 전용</span></h2>
      <fieldset className="radios" disabled={disabled} style={{ border: 0, padding: 0, margin: "0 0 10px", display: "grid", gap: 8 }}>
        <legend className="sr-only">판매 방식</legend>
        <label className="chkrow">
          <input type="radio" name="sales-mode" checked={!platform} onChange={() => set({ sellerType: "SELLER", official: "false" })} />
          <span><b>직접 판매자 상품</b><span className="fine" style={{ display: "block" }}>판매자 계정이 파는 상품입니다. 플랫폼은 아래 &lsquo;수수료 배분&rsquo;의 수수료만 받고 나머지는 판매자에게 정산합니다.</span></span>
        </label>
        <label className="chkrow">
          <input type="radio" name="sales-mode" checked={platform} onChange={() => set({ sellerType: "PLATFORM", sellerId: "" })} />
          <span><b>플랫폼 매입 상품</b><span className="fine" style={{ display: "block" }}>플랫폼이 공급자에게 사서 파는 상품입니다. 고객이 받은 달에 매입가 × 수량을 공급자에게 정산합니다.</span></span>
        </label>
      </fieldset>
      {!platform ? (
        <div className="grid2">
          <label htmlFor="cs-seller">
            판매자 계정 *
            <select id="cs-seller" value={vals.sellerId ?? ""} disabled={disabled} onChange={(e) => set({ sellerId: e.target.value })}>
              <option value="">선택</option>
              {sellerOpts.map(([k, t]) => <option key={k} value={k}>{t}</option>)}
            </select>
            <span className="fine">운영자가 판매자 대신 등록해도 상품은 그 판매자의 것입니다 (판매자가 자기 화면에서 보고 고칠 수 있음). 수수료율은 등록 뒤 아래 &lsquo;수수료 배분&rsquo;에서 정합니다.</span>
          </label>
        </div>
      ) : (
        <>
          <div className="grid2">
            <label htmlFor="cs-src">
              매입처
              <select id="cs-src" value={vals.purchase ?? ""} disabled={disabled} onChange={(e) => set({ purchase: e.target.value })} aria-describedby="cs-src-h">
                <option value="">선택 안 함 (매입가 미입력)</option>
                {supplierOpts.map(([k, t]) => <option key={k} value={k}>{t}</option>)}
                <option value={OWN_STOCK_KEY}>플랫폼 자체 재고 (공급자 없음)</option>
              </select>
              <span className="fine" id="cs-src-h">공급자가 목록에 없으면 <Link href="/admin/suppliers?tab=suppliers">상품공급자·판매자</Link>에서 먼저 등록하세요. 자체 재고는 줄 돈이 없고 매출이익 계산에만 씁니다.</span>
            </label>
            <label htmlFor="cs-cost">
              매입가 (원, 1개당)
              <input id="cs-cost" inputMode="numeric" maxLength={20} value={vals.unitCost ?? ""} disabled={disabled} onChange={(e) => set({ unitCost: e.target.value })} aria-describedby="cs-cost-h" />
              <span className="fine" id="cs-cost-h">{cost !== null ? formatWon(cost) : "운영자만 보는 금액입니다. 판매자·고객 화면에는 나오지 않습니다."}</span>
            </label>
          </div>
          <div className="note" role="status" aria-live="polite" style={{ marginTop: 10 }}>
            <b>매출이익 (판매가 − 매입가)</b>{" "}
            {margin === null ? (
              <span className="bd pending">{price === null ? "판매가를 입력하세요" : "매입가 미입력"}</span>
            ) : (
              <>
                <span style={margin < 0 ? { color: "var(--errInk)", fontWeight: 700 } : { fontWeight: 700 }}>{formatWon(margin)}</span>
                {pct !== null && <span className="fine"> ({pct}%)</span>}
                {margin < 0 && <span className="bd miss" style={{ marginLeft: 6 }}>역마진</span>}
              </>
            )}
            <div className="fine">판매가 {price !== null ? formatWon(price) : "—"} (위 &lsquo;판매가&rsquo; 칸) · 매입가 {cost !== null ? formatWon(cost) : "—"}. 수수료 배분에 QR매장 등 다른 당사자 몫이 있으면 그만큼 줄어듭니다. 주문할 때의 매입가가 주문에 고정됩니다.</div>
          </div>
          {(missing || savedFlag) && (
            <p className="missing" role="note" style={{ marginTop: 8 }}>
              <span className="bd pending">매입가 미입력</span> 공급자(또는 자체 재고)와 매입가를 넣지 않아도 저장할 수 있지만, 그동안 들어온 주문은 매입가 없이 기록되어 정산에서 따로 표시됩니다.
            </p>
          )}
        </>
      )}
    </section>
  );
}
