"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import type { Locale } from "@/i18n";
import { fillCount } from "@/i18n/plural";
import type { InquiryKind, InquiryStrings, InquiryTerms, TourLimits } from "./inquiry-keys";

/** POST /api/public/inquiries → contact (src/server/inquiries/contact.ts) */
type DoneContact = { officialWechat: string | null; replyMinutes: number; nightUntil: number | null };
import { CopyButton } from "./CopyButton";
import { STORE_CHOICE_RECENT } from "@/lib/inquiry-ref";
import { SellPhotoPicker, type SellPhoto, type SellPhotoLimits } from "./SellPhotoPicker";
import { clearResubmit, takeResubmit } from "./MyPageResubmit";
import { consentVars, type PublicBusinessInfo } from "@/lib/business-info-view";
import { CONSENT_TEXT_KEYS, consentTextId } from "@/lib/consent-texts";
import { PARTNERSHIP_LIMITS, PARTNERSHIP_MIN_CONTACTS, PARTNER_SECTOR_KEYS, isContactEmail, partnershipContactCount } from "@/lib/partnership";
import { FIND_LIMITS, FIND_MIN_FILLED, FIND_PICKUP, findFilledCount, isContactPhone, normalizeFindLink, type FindCategory } from "@/lib/find-request";

type Kind = InquiryKind;
interface Candidate { id: string; code: string; name: string; photoUrl: string | null }
interface Cfg { candidates: Candidate[]; mode: "NONE" | "AUTO" | "CHOICE"; consentVersion: string; stayDaysPerMonth: number; sellPhotos?: SellPhotoLimits }
type Field =
  | "wechatId" | "phone" | "moveIn" | "stay" | "people" | "message" | "store" | "consent" | "date" | "sellTitle" | "sellPrice" | "sellDefect" | "sellPhotos"
  | "findBrand" | "findQty" | "findPrice" | "findLink" | "sector" | "email";

/** same rule as the server (auth/service WECHAT_ID_RE) — the server re-checks */
const WECHAT_RE = /^[A-Za-z0-9_\-.+@]{3,40}$/;
const PEOPLE_OPTIONS = Array.from({ length: 10 }, (_, i) => i + 1);
/** TOUR: 1 … capacity (or 20 when the product has no maximum) */
const tourOptions = (t?: TourLimits) => Array.from({ length: Math.max(t?.capacity ?? 20, t?.minPeople ?? 1, 1) }, (_, i) => i + 1);

const SUBMIT_KEY = {
  RENT: "inq.submit", ESTATE: "inq.submit", ASK: "inq.submitAsk", SHOP: "inq.submitShop", TOUR: "inq.submitTour", AD: "inq.submitAd",
  LAND_REPORT: "inq.submitReport", SELL_REQUEST: "inq.submitSell", FIND_REQUEST: "inq.submitFind", PARTNERSHIP: "partner.submit",
} as const satisfies Record<Kind, keyof InquiryStrings>;

const fill = (tpl: string, v: Record<string, string | number>) => tpl.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));
const todayKst = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

async function getData<T>(path: string): Promise<T | null> {
  try {
    const r = await fetch(path, { credentials: "same-origin" });
    if (!r.ok) return null;
    return ((await r.json()) as { data: T }).data;
  } catch {
    return null;
  }
}

/**
 * 의향서 / 咨询 form (HANDOFF 2.4 · 2.6 · 3.3 · 4장 2번). Mirrors the server rules so the customer sees problems before
 * submitting; the server stays authoritative and every 4xx code has a translated message.
 *  - 微信号 + consent required; name / phone optional
 *  - RENT: move-in date, stay (months or days), people. people > maxPeople → occupancy popup (extraOk false → blocked);
 *    stay days < minMonths × stayDaysPerMonth → blocked
 *  - store choice: shown only when the visitor scanned ≥ 2 stores (mode CHOICE), no default — the customer must pick
 *  - SHOP / AD / LAND_REPORT: targetId (content) or listingId (land) + optional message
 *  - TOUR (travel product): date (today or later) + people within minPeople … capacity
 *  - SELL_REQUEST (我要卖, 生活用品 only since 2026-12-09): condition, name, price, defect (required for used items),
 *    description, optional photos (≤ cfg.sellPhotos.maxPhotos, uploaded on pick → photoTokens; visible to platform staff only)
 *  - FIND_REQUEST (帮我找, shopCat = luxury | living | beauty): WeChat ID or phone (at least one; no other kind relaxes the
 *    WeChat rule), ≥ FIND_MIN_FILLED of brand / name / qty / code / photos / max price / needed by / pickup / link /
 *    notes (src/lib/find-request.ts — same rule as the server)
 *  - PARTNERSHIP (合作咨询, footer): sector, company / name, message (required), optional photos; ≥ 2 of phone / WeChat ID /
 *    e-mail (src/lib/partnership.ts)
 */
export function InquiryForm({
  kind, listingId, targetId, locale, s, terms, tour, onClose, backHref, shopCat,
}: {
  kind: Kind;
  /** FIND_REQUEST: the shop section (sent as find.cat) */
  shopCat?: FindCategory;
  listingId?: string;
  /** SHOP → shop item id · TOUR → travel product id · AD → partner id */
  targetId?: string;
  locale: Locale;
  s: InquiryStrings;
  terms?: InquiryTerms;
  /** TOUR: min / max people of the travel product */
  tour?: TourLimits;
  /** inside a sheet: shows a close button on the success screen */
  onClose?: () => void;
  /** success screen link (default: the 租房 feed) */
  backHref?: string;
}) {
  const [cfg, setCfg] = useState<Cfg | null>(null);
  /** 사업자 정보 for the {company} / {privacyOfficer} consent placeholders (null → dictionary fallbacks) */
  const [biz, setBiz] = useState<PublicBusinessInfo | null>(null);
  const [wechatId, setWechatId] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [moveIn, setMoveIn] = useState("");
  const [stayUnit, setStayUnit] = useState<"months" | "days">("months");
  const [stay, setStay] = useState("");
  const [people, setPeople] = useState(String(kind === "TOUR" && tour?.minPeople ? tour.minPeople : 1));
  const [message, setMessage] = useState("");
  const [date, setDate] = useState("");
  const [sell, setSell] = useState({ cond: "USED", title: "", price: "", defect: "", desc: "" });
  const [sector, setSector] = useState("");
  const [email, setEmail] = useState("");
  const [find, setFind] = useState({ brand: "", title: "", qty: "", code: "", maxPrice: "", neededBy: "", pickup: "", link: "", notes: "" });
  const [photos, setPhotos] = useState<SellPhoto[]>([]);
  const [storeId, setStoreId] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [consentOpen, setConsentOpen] = useState(false);
  const [pop, setPop] = useState<null | "info" | "blocked">(null);
  const [ackOver, setAckOver] = useState(false);
  const [err, setErr] = useState<{ text: string; field?: Field } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ duplicate: boolean; wechat: string; phone: string; ref: string | null; contact: DoneContact | null } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const popOk = useRef<HTMLButtonElement>(null);
  const rent = kind === "RENT";
  const isTour = kind === "TOUR";
  const isSell = kind === "SELL_REQUEST";
  const isFind = kind === "FIND_REQUEST";
  const isPartner = kind === "PARTNERSHIP";
  const minP = tour?.minPeople ?? null;
  const capP = tour?.capacity ?? null;
  /** travel product of an agency: consent names the agency as recipient; the agency contacts the customer (2026-12-09) */
  const agencyName = isTour && tour?.agencyName ? tour.agencyName : null;
  const cvars = { ...consentVars(biz, { company: s["inq.consentCompanyFallback"], privacyOfficer: s["inq.consentOfficerFallback"] }), agency: agencyName ?? "" };
  /** per-kind consent text (src/lib/consent-texts.ts); its id is sent so the server records exactly what was agreed */
  const consentText = consentTextId(kind, { agency: !!agencyName });
  const consentKeys = CONSENT_TEXT_KEYS[consentText];

  async function loadCfg() {
    const c = await getData<Cfg>(`/api/public/inquiries/store-candidates?lang=${locale}`);
    if (c) setCfg(c);
    return c;
  }

  useEffect(() => {
    let live = true;
    Promise.all([
      getData<Cfg>(`/api/public/inquiries/store-candidates?lang=${locale}`),
      getData<{ user: { role: string; wechatId: string | null; nickname: string | null; phone: string | null } | null }>("/api/auth/me"),
      getData<PublicBusinessInfo | null>(`/api/public/business-info?lang=${locale}`),
    ]).then(([c, me, b]) => {
      if (!live) return;
      setBiz(b ?? null);
      // a failed config fetch still lets the form work: the server answers with STORE_CHOICE_REQUIRED and the list
      setCfg(c ?? { candidates: [], mode: "NONE", consentVersion: "", stayDaysPerMonth: 28 });
      const u = me?.user;
      if (u?.role === "CUSTOMER") {
        if (u.wechatId) setWechatId((v) => v || u.wechatId!);
        if (u.nickname) setName((v) => v || u.nickname!);
        if (u.phone) setPhone((v) => v || u.phone!);
      }
    });
    return () => {
      live = false;
    };
  }, [locale]);

  // 再次提交 from 마이페이지: the earlier answers of the same kind + target, taken once (MyPageResubmit)
  useEffect(() => {
    const p = takeResubmit(kind, listingId ?? targetId);
    if (!p) return;
    const h = setTimeout(() => {
      clearResubmit();
      if (p.moveIn) setMoveIn(p.moveIn);
      if (p.stayMonths) {
        setStayUnit("months");
        setStay(String(p.stayMonths));
      } else if (p.stayDays) {
        setStayUnit("days");
        setStay(String(p.stayDays));
      }
      if (p.people) setPeople(String(p.people));
      if (p.date) setDate(p.date);
      if (p.message) setMessage(p.message);
    }, 0);
    return () => clearTimeout(h);
  }, [kind, listingId, targetId]);

  useEffect(() => {
    if (pop) popOk.current?.focus();
  }, [pop]);

  const dpm = cfg?.stayDaysPerMonth ?? 28;
  const maxPeople = terms?.maxPeople ?? null;
  const minMonths = terms?.minMonths ?? null;
  const minDays = minMonths ? minMonths * dpm : null;
  const stayNum = /^\d{1,4}$/.test(stay.trim()) ? Number(stay.trim()) : null;
  const stayDays = stayNum === null ? null : stayUnit === "months" ? stayNum * dpm : stayNum;
  const over = rent && maxPeople !== null && maxPeople > 0 && Number(people) > maxPeople;
  const findQty = /^\d{1,3}$/.test(find.qty) ? Number(find.qty) : null;
  const findPrice = /^\d{1,10}$/.test(find.maxPrice) ? Number(find.maxPrice) : null;
  const findFilled = isFind
    ? findFilledCount({ ...find, qty: find.qty ? 1 : null, maxPrice: find.maxPrice ? 1 : null, pickup: find.pickup || null }, photos.length)
    : 0;

  function fail(text: string, field?: Field) {
    setErr({ text, field });
    if (field) {
      const el = formRef.current?.querySelector<HTMLElement>(`[data-field="${field}"]`);
      el?.focus();
      el?.scrollIntoView?.({ block: "center" });
    }
  }

  function onPeople(v: string) {
    setPeople(v);
    setAckOver(false);
    if (maxPeople && Number(v) > maxPeople) setPop(terms?.extraOk === false ? "blocked" : "info");
  }

  function closePop() {
    if (pop === "info") setAckOver(true);
    setPop(null);
    formRef.current?.querySelector<HTMLElement>('[data-field="people"]')?.focus();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !cfg) return;
    setErr(null);
    const wid = wechatId.trim();
    const ph = phone.trim();
    const em = email.trim();
    if (isPartner) {
      if (!sector) return fail(s["inq.err.SECTOR_REQUIRED"], "sector");
      if (!message.trim()) return fail(s["inq.err.MESSAGE_REQUIRED"], "message");
      if (partnershipContactCount({ phone: ph, wechatId: wid, email: em }) < PARTNERSHIP_MIN_CONTACTS) return fail(s["inq.err.CONTACTS_TOO_FEW"], ph ? (wid ? "email" : "wechatId") : "phone");
      if (em && !isContactEmail(em)) return fail(s["inq.err.EMAIL_FORMAT"], "email");
      if (ph && !isContactPhone(ph)) return fail(s["inq.err.PHONE_FORMAT"], "phone");
      if (photos.some((p) => p.status === "uploading")) return fail(s["inq.err.PHOTO_UPLOADING"], "sellPhotos");
      if (photos.some((p) => p.status === "error")) return fail(s["inq.err.PHOTO_FAILED"], "sellPhotos");
    } else if (!isFind && !wid) return fail(s["inq.err.WECHAT_REQUIRED"], "wechatId");
    // 帮我找: the item fields come first on screen, so they are checked first; contact right after them (below)
    if (!isFind && wid && !WECHAT_RE.test(wid)) return fail(s["err.WECHAT_ID_FORMAT"] + " " + s["auth.wechatIdHint"], "wechatId");
    if (rent) {
      if (!moveIn) return fail(s["inq.err.MOVE_IN_REQUIRED"], "moveIn");
      if (moveIn < todayKst()) return fail(s["inq.err.MOVE_IN_INVALID"], "moveIn");
      if (!stayNum || stayNum < 1) return fail(s["inq.err.STAY_REQUIRED"], "stay");
      if (minDays && stayDays !== null && stayDays < minDays) return fail(fillCount(s, "inq.err.STAY_TOO_SHORT", { months: minMonths!, days: minDays }), "stay");
      if (!people) return fail(s["inq.err.PEOPLE_REQUIRED"], "people");
      if (over && terms?.extraOk === false) {
        setPop("blocked");
        return fail(fillCount(s, "inq.err.PEOPLE_OVER_LIMIT", { n: maxPeople! }));
      }
      if (over && !ackOver) return setPop("info");
    }
    if (isTour) {
      if (!date) return fail(s["inq.err.DATE_REQUIRED"], "date");
      if (date < todayKst()) return fail(s["inq.err.DATE_INVALID"], "date");
      const n = Number(people);
      if (capP !== null && n > capP) return fail(fillCount(s, "inq.err.PEOPLE_OVER_CAPACITY", { n: capP }), "people");
      if (minP !== null && n < minP) return fail(fill(s["inq.err.PEOPLE_UNDER_MIN"], { n: minP }), "people");
    }
    if (isSell) {
      if (!sell.title.trim()) return fail(s["inq.err.SELL_TITLE_REQUIRED"], "sellTitle");
      if (!/^\d{1,10}$/.test(sell.price.trim()) || Number(sell.price) < 1) return fail(s["inq.err.SELL_PRICE_REQUIRED"], "sellPrice");
      if (sell.cond === "USED" && !sell.defect.trim()) return fail(s["inq.err.DEFECT_REQUIRED"], "sellDefect");
      if (photos.some((p) => p.status === "uploading")) return fail(s["inq.err.PHOTO_UPLOADING"], "sellPhotos");
      if (photos.some((p) => p.status === "error")) return fail(s["inq.err.PHOTO_FAILED"], "sellPhotos");
    }
    let findLink: string | null = null;
    if (isFind) {
      if (find.qty && (findQty === null || findQty < 1)) return fail(s["inq.err.FIND_QTY"], "findQty");
      if (find.maxPrice && (findPrice === null || findPrice < 1)) return fail(s["inq.err.FIND_PRICE"], "findPrice");
      const l = normalizeFindLink(find.link);
      if (!l.ok) return fail(s["inq.err.FIND_LINK_INVALID"], "findLink");
      findLink = l.value;
      if (photos.some((p) => p.status === "uploading")) return fail(s["inq.err.PHOTO_UPLOADING"], "sellPhotos");
      if (photos.some((p) => p.status === "error")) return fail(s["inq.err.PHOTO_FAILED"], "sellPhotos");
      if (findFilled < FIND_MIN_FILLED) return fail(fill(s["inq.err.FIND_TOO_FEW"], { min: FIND_MIN_FILLED }), "findBrand");
      if (!wid && !ph) return fail(s["inq.err.CONTACT_REQUIRED"], "wechatId");
      if (wid && !WECHAT_RE.test(wid)) return fail(s["err.WECHAT_ID_FORMAT"] + " " + s["auth.wechatIdHint"], "wechatId");
      if (ph && !isContactPhone(ph)) return fail(s["inq.err.PHONE_FORMAT"], "phone");
    }
    if (kind === "ASK" && !message.trim()) return fail(s["inq.err.MESSAGE_REQUIRED"], "message");
    if (cfg.mode === "CHOICE" && !storeId) return fail(s["inq.err.STORE_CHOICE_REQUIRED"], "store");
    if (!consent) return fail(s["inq.err.CONSENT_REQUIRED"], "consent");

    const body: Record<string, unknown> = {
      kind,
      wechatId: wid || null,
      name: name.trim() || null,
      phone: ph || null,
      message: isFind ? null : message.trim() || null,
      lang: locale,
      consent: true,
      consentVersion: cfg.consentVersion || null,
      consentText,
      chosenStoreId: cfg.mode === "CHOICE" ? storeId : null,
    };
    if (listingId) body.listingId = listingId;
    if (targetId) body.targetId = targetId;
    if (isTour) {
      body.date = date;
      body.people = Number(people);
    }
    if (isSell)
      body.sell = {
        cat: "living", cond: sell.cond, title: sell.title.trim(), price: Number(sell.price.trim()),
        defect: sell.defect.trim() || null, desc: sell.desc.trim() || null,
      };
    if (isFind)
      body.find = {
        cat: shopCat ?? "living", brand: find.brand.trim() || null, title: find.title.trim() || null, qty: findQty, code: find.code.trim() || null,
        maxPrice: findPrice, neededBy: find.neededBy.trim() || null, pickup: find.pickup || null, link: findLink, notes: find.notes.trim() || null,
      };
    if (isPartner) {
      body.partnership = { sector };
      body.email = em || null;
    }
    if ((isSell || isFind || isPartner) && photos.length) body.photoTokens = photos.map((p) => p.token).filter((t): t is string => !!t);
    if (rent) {
      body.moveIn = moveIn;
      body[stayUnit === "months" ? "stayMonths" : "stayDays"] = stayNum;
      body.people = Number(people);
    }
    setBusy(true);
    let r: Response;
    try {
      r = await fetch("/api/public/inquiries", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" });
    } catch {
      setBusy(false);
      return fail(s["err.NETWORK"]);
    }
    const j = (await r.json().catch(() => null)) as { data?: { duplicate: boolean; ref?: string; contact?: DoneContact | null }; error?: { code: string; details?: Record<string, unknown> } } | null;
    setBusy(false);
    if (r.ok && j?.data) {
      setDone({ duplicate: j.data.duplicate, wechat: wid, phone: ph, ref: j.data.ref ?? null, contact: j.data.contact ?? null });
      return;
    }
    await onError(r.status, j?.error?.code ?? "UNKNOWN", j?.error?.details ?? {});
  }

  async function onError(status: number, code: string, d: Record<string, unknown>) {
    switch (code) {
      case "STORE_CHOICE_REQUIRED":
      case "STORE_CHOICE_INVALID": {
        const list = Array.isArray(d.candidates) ? (d.candidates as Candidate[]) : null;
        if (list && cfg) setCfg({ ...cfg, candidates: list, mode: list.length === 0 ? "NONE" : list.length === 1 ? "AUTO" : "CHOICE" });
        else await loadCfg();
        setStoreId(null);
        return fail(s[`inq.err.${code}`], "store");
      }
      case "CONSENT_VERSION_CHANGED": {
        const v = typeof d.consentVersion === "string" ? d.consentVersion : null;
        if (v && cfg) setCfg({ ...cfg, consentVersion: v });
        else await loadCfg();
        setConsent(false);
        setConsentOpen(true);
        return fail(s["inq.err.CONSENT_VERSION_CHANGED"], "consent");
      }
      case "CONSENT_TEXT_CHANGED":
        // the page is stale (e.g. the travel product's agency changed): its consent text no longer applies
        setConsent(false);
        return fail(s["inq.err.CONSENT_TEXT_CHANGED"], "consent");
      case "STAY_TOO_SHORT":
        return fail(fillCount(s, "inq.err.STAY_TOO_SHORT", { months: Number(d.minMonths ?? minMonths ?? 0), days: Number(d.minDays ?? minDays ?? 0) }), "stay");
      case "PEOPLE_OVER_LIMIT":
        setPop("blocked");
        return fail(fillCount(s, "inq.err.PEOPLE_OVER_LIMIT", { n: Number(d.maxPeople ?? maxPeople ?? 0) }), "people");
      case "MOVE_IN_INVALID":
        return fail(s["inq.err.MOVE_IN_INVALID"], "moveIn");
      case "MOVE_IN_REQUIRED":
        return fail(s["inq.err.MOVE_IN_REQUIRED"], "moveIn");
      case "STAY_REQUIRED":
      case "STAY_AMBIGUOUS":
        return fail(s["inq.err.STAY_REQUIRED"], "stay");
      case "PEOPLE_REQUIRED":
        return fail(s["inq.err.PEOPLE_REQUIRED"], "people");
      case "MESSAGE_REQUIRED":
        return fail(s["inq.err.MESSAGE_REQUIRED"], "message");
      case "WECHAT_ID_FORMAT":
        return fail(s["err.WECHAT_ID_FORMAT"] + " " + s["auth.wechatIdHint"], "wechatId");
      case "WECHAT_REQUIRED":
        return fail(s["inq.err.WECHAT_REQUIRED"], "wechatId");
      case "CONTACT_REQUIRED":
        return fail(s["inq.err.CONTACT_REQUIRED"], "wechatId");
      case "PHONE_FORMAT":
        return fail(s["inq.err.PHONE_FORMAT"], "phone");
      case "FIND_TOO_FEW":
      case "FIND_REQUIRED":
        return fail(fill(s["inq.err.FIND_TOO_FEW"], { min: Number(d.min ?? FIND_MIN_FILLED) }), "findBrand");
      case "CONTACTS_TOO_FEW":
        return fail(s["inq.err.CONTACTS_TOO_FEW"], "phone");
      case "EMAIL_FORMAT":
        return fail(s["inq.err.EMAIL_FORMAT"], "email");
      case "SECTOR_REQUIRED":
        return fail(s["inq.err.SECTOR_REQUIRED"], "sector");
      case "FIND_LINK_INVALID":
        return fail(s["inq.err.FIND_LINK_INVALID"], "findLink");
      case "CATEGORY_NOT_ALLOWED":
        return fail(s["inq.err.CATEGORY_NOT_ALLOWED"]);
      case "LISTING_NOT_FOUND":
      case "LISTING_REQUIRED":
        return fail(s["inq.err.LISTING_NOT_FOUND"]);
      case "TARGET_NOT_FOUND":
      case "TARGET_REQUIRED":
        return fail(s["inq.err.TARGET_NOT_FOUND"]);
      case "SOLD_OUT":
        return fail(s["inq.err.SOLD_OUT"]);
      case "LAND_ONLY":
        return fail(s["inq.err.LAND_ONLY"]);
      case "DATE_REQUIRED":
        return fail(s["inq.err.DATE_REQUIRED"], "date");
      case "DATE_INVALID":
        return fail(s["inq.err.DATE_INVALID"], "date");
      case "PEOPLE_OVER_CAPACITY":
        return fail(fillCount(s, "inq.err.PEOPLE_OVER_CAPACITY", { n: Number(d.capacity ?? capP ?? 0) }), "people");
      case "PEOPLE_UNDER_MIN":
        return fail(fill(s["inq.err.PEOPLE_UNDER_MIN"], { n: Number(d.minPeople ?? minP ?? 0) }), "people");
      case "DEFECT_REQUIRED":
        return fail(s["inq.err.DEFECT_REQUIRED"], "sellDefect");
      case "SELL_REQUIRED":
        return fail(s["inq.err.SELL_TITLE_REQUIRED"], "sellTitle");
      case "PHOTO_TOKEN_INVALID":
      case "PHOTO_TOKEN_DUPLICATE":
        // the uploads are no longer usable: mark them so the customer removes and re-adds them
        setPhotos((ps) => ps.map((p) => ({ ...p, status: "error", token: null, error: s["inq.err.PHOTO_TOKEN_INVALID"] })));
        return fail(s["inq.err.PHOTO_TOKEN_INVALID"], "sellPhotos");
      case "TOO_MANY_PHOTOS":
        return fail(fill(s["inq.err.TOO_MANY_PHOTOS"], { n: Number(d.maxPhotos ?? cfg?.sellPhotos?.maxPhotos ?? 0) }), "sellPhotos");
      case "RATE_LIMITED":
        return fail(s["err.RATE_LIMITED"]);
      case "BAD_ORIGIN":
        return fail(s["err.BAD_ORIGIN"]);
      case "VALIDATION":
        return fail(s["err.VALIDATION"]);
      default:
        return fail(status === 429 ? s["err.RATE_LIMITED"] : s["err.UNKNOWN"]);
    }
  }

  if (done) {
    return (
      <div className="inq-done" role="status">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
        <h2>{s["inq.done.title"]}</h2>
        <p>{isPartner ? s["inq.done.bodyPartner"] : agencyName && done.wechat ? fill(s["inq.done.bodyTour"], { agency: agencyName, wechat: done.wechat }) : done.wechat ? fill(s["inq.done.body"], { wechat: done.wechat }) : fill(s["inq.done.bodyPhone"], { phone: done.phone })}</p>
        {agencyName && tour?.policy?.length ? (
          <div className="cfull" style={{ textAlign: "left" }}>
            <b>{s["travel.policyTitle"]}</b>
            <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>{tour.policy.map((l) => <li key={l}>{l}</li>)}</ul>
          </div>
        ) : null}
        {done.ref && <p className="inq-ref"><b translate="no">{fill(s["inq.done.ref"], { ref: done.ref })}</b></p>}
        {!isPartner && done.contact && (
          <p className="fine">{done.contact.nightUntil !== null ? fill(s["inq.done.night"], { h: done.contact.nightUntil }) : fill(s["inq.done.reply"], { n: done.contact.replyMinutes })}</p>
        )}
        {done.contact?.officialWechat && (
          <p className="fine">
            {fill(s["inq.done.official"], { id: done.contact.officialWechat })}{" "}
            <CopyButton value={done.contact.officialWechat} label={s["inq.done.copyId"]} done={s["common.copied"]} failed={s["common.copyFail"]} />
          </p>
        )}
        {done.duplicate && <p className="fine">{s["inq.done.duplicate"]}</p>}
        {kind === "RENT" || kind === "ESTATE" ? (
          <Link className="go alt" href={backHref ?? `/${locale}`}>{s["inq.done.more"]}</Link>
        ) : !backHref ? (
          <Link className="go alt" href={`/${locale}`}>{s["inq.done.home"]}</Link>
        ) : (
          <Link className="go alt" href={backHref}>{s["inq.done.back"]}</Link>
        )}
        {onClose && (
          <button type="button" className="go ghost" onClick={onClose}>{s["inq.close"]}</button>
        )}
      </div>
    );
  }

  const inv = (f: Field) => (err?.field === f ? true : undefined);
  const req = <span className="req" aria-label={s["inq.requiredMark"]}>*</span>;
  const minHint = minDays ? fillCount(s, "inq.stayMin", { months: minMonths!, days: minDays }) : null;
  const stayShort = rent && minDays !== null && stayDays !== null && stayDays < minDays;

  const wechatInput = (
    <input
      data-field="wechatId" name="wechatId" value={wechatId} onChange={(e) => setWechatId(e.target.value)} placeholder={s["inq.wechatIdPh"]}
      autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={40} required={!isFind && !isPartner} aria-invalid={inv("wechatId")}
    />
  );
  const nameInput = <input name="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoComplete="name" />;
  const findTxt = (k: "brand" | "title" | "code" | "neededBy" | "link" | "notes") => ({
    name: `find-${k}`, value: find[k], onChange: (e: { target: { value: string } }) => setFind((f) => ({ ...f, [k]: e.target.value })),
  });
  const findShort = findFilled < FIND_MIN_FILLED;

  return (
    <form ref={formRef} className="f inq" onSubmit={submit} noValidate aria-busy={!cfg || busy}>
      {isPartner ? (
        <>
          <label>
            <span>{s["partner.sector"]} {req}</span>
            <select data-field="sector" name="sector" value={sector} onChange={(e) => setSector(e.target.value)} required aria-invalid={inv("sector")}>
              <option value="">{s["partner.sectorPh"]}</option>
              {PARTNER_SECTOR_KEYS.map((k) => <option key={k} value={k}>{s[`partner.sector.${k}`]}</option>)}
            </select>
          </label>
          <label>
            {s["partner.name"]}
            <input name="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={PARTNERSHIP_LIMITS.name} autoComplete="organization" />
          </label>
          <label>
            <span>{s["partner.message"]} {req}</span>
            <textarea
              data-field="message" name="message" rows={5} maxLength={PARTNERSHIP_LIMITS.message} value={message} onChange={(e) => setMessage(e.target.value)}
              placeholder={s["partner.messagePh"]} required aria-invalid={inv("message")}
            />
          </label>
          {cfg?.sellPhotos && <SellPhotoPicker s={s} legend={s["partner.photos"]} limits={cfg.sellPhotos} photos={photos} setPhotos={setPhotos} invalid={inv("sellPhotos")} />}
          <fieldset className="fs" aria-describedby="partner-contact-hint">
            <legend>{s["partner.contact"]} {req}</legend>
            <span id="partner-contact-hint" className={err?.field && ["phone", "wechatId", "email"].includes(err.field) ? "fine bad" : "fine"}>{s["partner.contactHint"]}</span>
            <label>
              {s["find.phone"]}
              <input
                data-field="phone" name="phone" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30}
                autoComplete="tel" placeholder={s["find.phonePh"]} aria-invalid={inv("phone")}
              />
            </label>
            <label>
              {s["inq.wechatId"]}
              {wechatInput}
            </label>
            <label>
              {s["partner.email"]}
              <input
                data-field="email" name="email" type="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={PARTNERSHIP_LIMITS.email}
                autoComplete="email" autoCapitalize="none" spellCheck={false} placeholder={s["partner.emailPh"]} aria-invalid={inv("email")}
              />
            </label>
          </fieldset>
        </>
      ) : isFind ? (
        <>
          <p className="fine" style={{ margin: 0 }}>{fill(s["find.intro"], { min: FIND_MIN_FILLED })}</p>
          <fieldset className="fs" aria-describedby="find-filled">
            <legend>{s["find.section"]}</legend>
            <span id="find-filled" className={findShort && err?.field === "findBrand" ? "fine bad" : "fine"} aria-live="polite">
              {fill(s["find.filled"], { n: findFilled, min: FIND_MIN_FILLED })}
            </span>
            <div className="two">
              <label>
                {s["find.brand"]}
                <input data-field="findBrand" {...findTxt("brand")} maxLength={FIND_LIMITS.brand} placeholder={s["find.brandPh"]} aria-invalid={inv("findBrand")} />
              </label>
              <label>
                {s["find.title"]}
                <input {...findTxt("title")} maxLength={FIND_LIMITS.title} placeholder={s["find.titlePh"]} />
              </label>
            </div>
            <div className="two">
              <label>
                {s["find.qty"]}
                <input
                  data-field="findQty" name="find-qty" inputMode="numeric" pattern="\d*" maxLength={3} placeholder="1" value={find.qty}
                  onChange={(e) => setFind((f) => ({ ...f, qty: e.target.value.replace(/\D/g, "").slice(0, 3) }))} aria-invalid={inv("findQty")}
                />
              </label>
              <label>
                {s["find.code"]}
                <input {...findTxt("code")} maxLength={FIND_LIMITS.code} placeholder={s["find.codePh"]} autoCapitalize="characters" spellCheck={false} />
              </label>
            </div>
            {cfg?.sellPhotos && <SellPhotoPicker s={s} limits={cfg.sellPhotos} photos={photos} setPhotos={setPhotos} invalid={inv("sellPhotos")} />}
            <label>
              {s["find.maxPrice"]}
              <input
                data-field="findPrice" name="find-maxPrice" inputMode="numeric" pattern="\d*" maxLength={10} placeholder="300000" value={find.maxPrice}
                onChange={(e) => setFind((f) => ({ ...f, maxPrice: e.target.value.replace(/\D/g, "").slice(0, 10) }))} aria-invalid={inv("findPrice")}
              />
            </label>
            <div className="two">
              <label>
                {s["find.neededBy"]}
                <input {...findTxt("neededBy")} maxLength={FIND_LIMITS.neededBy} placeholder={s["find.neededByPh"]} />
              </label>
              <label>
                {s["find.pickup"]}
                <select name="find-pickup" value={find.pickup} onChange={(e) => setFind((f) => ({ ...f, pickup: e.target.value }))}>
                  <option value="">{s["find.pickup.none"]}</option>
                  {FIND_PICKUP.map((p) => <option key={p} value={p}>{s[`find.pickup.${p}`]}</option>)}
                </select>
              </label>
            </div>
            <label>
              {s["find.link"]}
              <input
                data-field="findLink" {...findTxt("link")} type="url" inputMode="url" maxLength={2000} placeholder={s["find.linkPh"]}
                autoCapitalize="none" spellCheck={false} aria-invalid={inv("findLink")}
              />
            </label>
            <label>
              {s["find.notes"]}
              <textarea {...findTxt("notes")} rows={2} maxLength={FIND_LIMITS.notes} placeholder={s["find.notesPh"]} />
            </label>
          </fieldset>
          <fieldset className="fs" aria-describedby="find-contact-hint">
            <legend>{s["find.contact"]} {req}</legend>
            <span id="find-contact-hint" className={err?.field === "wechatId" && !wechatId.trim() && !phone.trim() ? "fine bad" : "fine"}>{s["find.contactHint"]}</span>
            <label>
              {s["inq.wechatId"]}
              {wechatInput}
            </label>
            <label>
              {s["find.phone"]}
              <input
                data-field="phone" name="phone" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30}
                autoComplete="tel" placeholder={s["find.phonePh"]} aria-invalid={inv("phone")}
              />
            </label>
            <label>
              {s["inq.name"]}
              {nameInput}
            </label>
          </fieldset>
        </>
      ) : (
        <>
          <label>
            <span>{s["inq.wechatId"]} {req}</span>
            {wechatInput}
          </label>
          <div className="two">
            <label>
              {s["inq.name"]}
              {nameInput}
            </label>
            <label>
              {s["inq.phone"]}
              <input name="phone" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} autoComplete="tel" />
            </label>
          </div>
        </>
      )}

      {rent && (
        <>
          <label>
            <span>{s["inq.moveIn"]} {req}</span>
            <input data-field="moveIn" type="date" name="moveIn" value={moveIn} min={todayKst()} onChange={(e) => setMoveIn(e.target.value)} required aria-invalid={inv("moveIn")} />
          </label>
          <fieldset className="fs">
            <legend>{s["inq.stay"]} {req}</legend>
            <div className="seg" role="group" aria-label={s["inq.stay"]}>
              <button type="button" aria-pressed={stayUnit === "months"} onClick={() => setStayUnit("months")}>{s["inq.stayByMonths"]}</button>
              <button type="button" aria-pressed={stayUnit === "days"} onClick={() => setStayUnit("days")}>{s["inq.stayByDays"]}</button>
            </div>
            <div className="unit">
              <input
                data-field="stay" name="stay" inputMode="numeric" pattern="\d*" value={stay} onChange={(e) => setStay(e.target.value.replace(/\D/g, "").slice(0, 4))}
                aria-label={`${s["inq.stay"]} (${stayUnit === "months" ? s["inq.stayMonthsUnit"] : s["inq.stayDaysUnit"]})`} aria-invalid={inv("stay") || stayShort || undefined}
                aria-describedby={minHint ? "inq-stay-min" : undefined}
              />
              <span aria-hidden="true">{stayUnit === "months" ? s["inq.stayMonthsUnit"] : s["inq.stayDaysUnit"]}</span>
            </div>
            {minHint && <span id="inq-stay-min" className={stayShort ? "fine bad" : "fine"}>{minHint}</span>}
          </fieldset>
          <label>
            <span>{s["inq.people"]} {req}{maxPeople ? <span className="fine"> · {fill(s["inq.peopleMax"], { n: maxPeople })}</span> : null}</span>
            <select data-field="people" name="people" value={people} onChange={(e) => onPeople(e.target.value)} aria-invalid={inv("people")}>
              {PEOPLE_OPTIONS.map((n) => <option key={n} value={n}>{fill(s["inq.peopleValue"], { n })}</option>)}
            </select>
            {over && terms?.extraOk !== false && <span className="fine warnt">{s["inq.peopleOverOk"]}</span>}
          </label>
        </>
      )}

      {isTour && (
        <div className="two">
          <label>
            <span>{s["inq.date"]} {req}</span>
            <input data-field="date" type="date" name="date" value={date} min={todayKst()} onChange={(e) => setDate(e.target.value)} required aria-invalid={inv("date")} />
          </label>
          <label>
            <span>{s["inq.tourPeople"]} {req}</span>
            <select data-field="people" name="people" value={people} onChange={(e) => setPeople(e.target.value)} aria-invalid={inv("people")} aria-describedby={minP || capP ? "inq-tour-pp" : undefined}>
              {tourOptions(tour).map((n) => <option key={n} value={n}>{fill(s["inq.peopleValue"], { n })}</option>)}
            </select>
          </label>
          {(minP || capP) && (
            <span id="inq-tour-pp" className={(minP && Number(people) < minP) || (capP && Number(people) > capP) ? "fine bad" : "fine"} style={{ gridColumn: "1 / -1" }}>
              {minP && capP ? fill(s["travel.peopleRange"], { min: minP, max: capP }) : minP ? fill(s["travel.peopleMin"], { n: minP }) : fill(s["travel.peopleMax"], { n: capP! })}
            </span>
          )}
        </div>
      )}

      {isSell && (
        <>
          <p className="fine" style={{ margin: 0 }}>{s["sell.intro"]}</p>
          <div className="two">
            {/* 2026-12-09: 내 물건 팔기 is 생활용품 only — the category is fixed (the server refuses others) */}
            <div className="lbl">
              {s["sell.cat"]}
              <output name="sellCat" className="fixed">{s["shop.cat.living"]}</output>
            </div>
            <label>
              {s["sell.cond"]}
              <select name="sellCond" value={sell.cond} onChange={(e) => setSell({ ...sell, cond: e.target.value })}>
                <option value="USED">{s["shop.cond.USED"]}</option>
                <option value="NEW">{s["shop.cond.NEW"]}</option>
              </select>
            </label>
          </div>
          <label>
            <span>{s["sell.itemTitle"]} {req}</span>
            <input data-field="sellTitle" name="sellTitle" maxLength={40} value={sell.title} onChange={(e) => setSell({ ...sell, title: e.target.value })} aria-invalid={inv("sellTitle")} />
          </label>
          <label>
            <span>{s["sell.price"]} {req}</span>
            <input
              data-field="sellPrice" name="sellPrice" inputMode="numeric" pattern="\d*" maxLength={10} placeholder="30000" value={sell.price}
              onChange={(e) => setSell({ ...sell, price: e.target.value.replace(/\D/g, "").slice(0, 10) })} aria-invalid={inv("sellPrice")}
            />
          </label>
          <label>
            <span>{s["sell.defect"]} {sell.cond === "USED" && req}</span>
            <textarea data-field="sellDefect" name="sellDefect" rows={2} maxLength={200} placeholder={s["sell.defectPh"]} value={sell.defect} onChange={(e) => setSell({ ...sell, defect: e.target.value })} aria-invalid={inv("sellDefect")} />
          </label>
          <label>
            {s["sell.desc"]}
            <textarea name="sellDesc" rows={3} maxLength={300} placeholder={s["sell.descPh"]} value={sell.desc} onChange={(e) => setSell({ ...sell, desc: e.target.value })} />
          </label>
          {cfg?.sellPhotos && <SellPhotoPicker s={s} limits={cfg.sellPhotos} photos={photos} setPhotos={setPhotos} invalid={inv("sellPhotos")} />}
        </>
      )}

      {!isFind && !isPartner && (
        <label>
          <span>{kind === "ASK" ? <>{s["inq.messageAsk"]} {req}</> : s["inq.message"]}</span>
          <textarea
            data-field="message" name="message" rows={kind === "ASK" ? 5 : 3} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)}
            placeholder={kind === "ASK" ? s["inq.messageAskPh"] : undefined} aria-invalid={inv("message")}
          />
        </label>
      )}

      {cfg?.mode === "CHOICE" && (
        <fieldset className="fs" aria-describedby="inq-store-hint">
          <legend>{s["inq.store.title"]} {req}</legend>
          <span id="inq-store-hint" className="fine">{s["inq.store.hint"]}</span>
          <div className="stores" role="radiogroup" aria-label={s["inq.store.title"]} aria-invalid={inv("store")}>
            {cfg.candidates.map((c, i) => (
              <label key={c.id} className="stopt">
                <input type="radio" name="store" value={c.id} checked={storeId === c.id} onChange={() => setStoreId(c.id)} data-field={i === 0 ? "store" : undefined} />
                {c.photoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- own /api/public/stores thumbnail
                  <img src={c.photoUrl} alt={fill(s["inq.store.photo"], { name: c.name })} loading="lazy" decoding="async" />
                ) : (
                  <span className="noph" aria-hidden="true">{c.name.slice(0, 1)}</span>
                )}
                <span className="stn">
                  <b>{c.name}</b>
                  <small translate="no">{fill(s["inq.store.code"], { code: c.code })}</small>
                </span>
              </label>
            ))}
            <label className="stopt">
              <input type="radio" name="store" value={STORE_CHOICE_RECENT} checked={storeId === STORE_CHOICE_RECENT} onChange={() => setStoreId(STORE_CHOICE_RECENT)} />
              <span className="noph" aria-hidden="true">?</span>
              <span className="stn"><b>{s["inq.store.unsure"]}</b></span>
            </label>
          </div>
        </fieldset>
      )}

      {agencyName && tour?.policy?.length ? (
        <div className="cfull" aria-label={s["travel.policyTitle"]}>
          <b>{s["travel.policyTitle"]}</b>
          <ul style={{ margin: "4px 0", paddingLeft: 18 }}>{tour.policy.map((l) => <li key={l}>{l}</li>)}</ul>
          <span className="fine">{s["travel.policyNote"]}</span>
        </div>
      ) : null}

      <div className="consent">
        <label className="chk">
          <input data-field="consent" type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} aria-invalid={inv("consent")} aria-describedby="inq-consent-ver" />
          <span>{fill(s[consentKeys.short], cvars)} {req}</span>
        </label>
        <button type="button" className="lnk" aria-expanded={consentOpen} aria-controls="inq-consent-full" onClick={() => setConsentOpen((v) => !v)}>
          {consentOpen ? s["inq.consentLess"] : s["inq.consentMore"]}
        </button>
        {consentOpen && <div id="inq-consent-full" className="cfull">{fill(s[consentKeys.full], cvars)}</div>}
        {cfg?.consentVersion ? <span id="inq-consent-ver" className="fine" translate="no">{fill(s["inq.consentVersion"], { v: cfg.consentVersion })}</span> : null}
      </div>

      {err && <p className="msg-err" role="alert" style={{ margin: 0 }}>{err.text}</p>}
      <button type="submit" className="go" disabled={busy || !cfg}>
        {!cfg ? s["inq.loading"] : busy ? s["inq.submitting"] : s[SUBMIT_KEY[kind]]}
      </button>

      {pop && (
        <div
          className="pop"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="inq-pop-t"
          aria-describedby="inq-pop-b"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              closePop();
            }
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) closePop();
          }}
        >
          <div className="popc">
            <h2 id="inq-pop-t">{s["inq.pop.title"]}</h2>
            <div id="inq-pop-b">
              <p>{fill(s["inq.pop.max"], { n: maxPeople ?? "" })}</p>
              <p><b>{terms?.extraOk === false ? s["detail.extraNo"] : fill(s["detail.extraOk"], { fee: terms?.extraFee ?? "-" })}</b></p>
              {terms?.penalty ? <p>{fill(s["detail.penalty"], { fee: terms.penalty })}</p> : null}
            </div>
            <button ref={popOk} type="button" className="go alt" onClick={closePop}>
              {pop === "blocked" ? s["inq.pop.change"] : s["inq.pop.ok"]}
            </button>
          </div>
        </div>
      )}
    </form>
  );
}
