"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import type { Locale } from "@/i18n";
import type { InquiryStrings, InquiryTerms } from "./inquiry-keys";

type Kind = "RENT" | "ESTATE" | "ASK";
interface Candidate { id: string; code: string; name: string; photoUrl: string | null }
interface Cfg { candidates: Candidate[]; mode: "NONE" | "AUTO" | "CHOICE"; consentVersion: string; stayDaysPerMonth: number }
type Field = "wechatId" | "moveIn" | "stay" | "people" | "message" | "store" | "consent";

/** same rule as the server (auth/service WECHAT_ID_RE) — the server re-checks */
const WECHAT_RE = /^[A-Za-z0-9_\-.+@]{3,40}$/;
const PEOPLE_OPTIONS = Array.from({ length: 10 }, (_, i) => i + 1);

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
 */
export function InquiryForm({
  kind, listingId, locale, s, terms, onClose,
}: {
  kind: Kind;
  listingId?: string;
  locale: Locale;
  s: InquiryStrings;
  terms?: InquiryTerms;
  /** inside a sheet: shows a close button on the success screen */
  onClose?: () => void;
}) {
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [wechatId, setWechatId] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [moveIn, setMoveIn] = useState("");
  const [stayUnit, setStayUnit] = useState<"months" | "days">("months");
  const [stay, setStay] = useState("");
  const [people, setPeople] = useState("1");
  const [message, setMessage] = useState("");
  const [storeId, setStoreId] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [consentOpen, setConsentOpen] = useState(false);
  const [pop, setPop] = useState<null | "info" | "blocked">(null);
  const [ackOver, setAckOver] = useState(false);
  const [err, setErr] = useState<{ text: string; field?: Field } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ duplicate: boolean; wechat: string } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const popOk = useRef<HTMLButtonElement>(null);
  const rent = kind === "RENT";

  async function loadCfg() {
    const c = await getData<Cfg>("/api/public/inquiries/store-candidates");
    if (c) setCfg(c);
    return c;
  }

  useEffect(() => {
    let live = true;
    Promise.all([
      getData<Cfg>("/api/public/inquiries/store-candidates"),
      getData<{ user: { role: string; wechatId: string | null; nickname: string | null; phone: string | null } | null }>("/api/auth/me"),
    ]).then(([c, me]) => {
      if (!live) return;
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
  }, []);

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
    if (!wid) return fail(s["inq.err.WECHAT_REQUIRED"], "wechatId");
    if (!WECHAT_RE.test(wid)) return fail(s["err.WECHAT_ID_FORMAT"] + " " + s["auth.wechatIdHint"], "wechatId");
    if (rent) {
      if (!moveIn) return fail(s["inq.err.MOVE_IN_REQUIRED"], "moveIn");
      if (moveIn < todayKst()) return fail(s["inq.err.MOVE_IN_INVALID"], "moveIn");
      if (!stayNum || stayNum < 1) return fail(s["inq.err.STAY_REQUIRED"], "stay");
      if (minDays && stayDays !== null && stayDays < minDays) return fail(fill(s["inq.err.STAY_TOO_SHORT"], { months: minMonths!, days: minDays }), "stay");
      if (!people) return fail(s["inq.err.PEOPLE_REQUIRED"], "people");
      if (over && terms?.extraOk === false) {
        setPop("blocked");
        return fail(fill(s["inq.err.PEOPLE_OVER_LIMIT"], { n: maxPeople! }));
      }
      if (over && !ackOver) return setPop("info");
    }
    if (kind === "ASK" && !message.trim()) return fail(s["inq.err.MESSAGE_REQUIRED"], "message");
    if (cfg.mode === "CHOICE" && !storeId) return fail(s["inq.err.STORE_CHOICE_REQUIRED"], "store");
    if (!consent) return fail(s["inq.err.CONSENT_REQUIRED"], "consent");

    const body: Record<string, unknown> = {
      kind,
      wechatId: wid,
      name: name.trim() || null,
      phone: phone.trim() || null,
      message: message.trim() || null,
      lang: locale,
      consent: true,
      consentVersion: cfg.consentVersion || null,
      chosenStoreId: cfg.mode === "CHOICE" ? storeId : null,
    };
    if (listingId) body.listingId = listingId;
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
    const j = (await r.json().catch(() => null)) as { data?: { duplicate: boolean }; error?: { code: string; details?: Record<string, unknown> } } | null;
    setBusy(false);
    if (r.ok && j?.data) {
      setDone({ duplicate: j.data.duplicate, wechat: wid });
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
      case "STAY_TOO_SHORT":
        return fail(fill(s["inq.err.STAY_TOO_SHORT"], { months: Number(d.minMonths ?? minMonths ?? 0), days: Number(d.minDays ?? minDays ?? 0) }), "stay");
      case "PEOPLE_OVER_LIMIT":
        setPop("blocked");
        return fail(fill(s["inq.err.PEOPLE_OVER_LIMIT"], { n: Number(d.maxPeople ?? maxPeople ?? 0) }), "people");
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
      case "LISTING_NOT_FOUND":
      case "LISTING_REQUIRED":
        return fail(s["inq.err.LISTING_NOT_FOUND"]);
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
        <p>{fill(s["inq.done.body"], { wechat: done.wechat })}</p>
        {done.duplicate && <p className="fine">{s["inq.done.duplicate"]}</p>}
        <Link className="go alt" href={`/${locale}`}>{s["inq.done.more"]}</Link>
        {onClose && (
          <button type="button" className="go ghost" onClick={onClose}>{s["inq.close"]}</button>
        )}
      </div>
    );
  }

  const inv = (f: Field) => (err?.field === f ? true : undefined);
  const req = <span className="req" aria-label={s["inq.requiredMark"]}>*</span>;
  const minHint = minDays ? fill(s["inq.stayMin"], { months: minMonths!, days: minDays }) : null;
  const stayShort = rent && minDays !== null && stayDays !== null && stayDays < minDays;

  return (
    <form ref={formRef} className="f inq" onSubmit={submit} noValidate aria-busy={!cfg || busy}>
      <label>
        <span>{s["inq.wechatId"]} {req}</span>
        <input
          data-field="wechatId" name="wechatId" value={wechatId} onChange={(e) => setWechatId(e.target.value)} placeholder={s["inq.wechatIdPh"]}
          autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={40} required aria-invalid={inv("wechatId")}
        />
      </label>
      <div className="two">
        <label>
          {s["inq.name"]}
          <input name="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoComplete="name" />
        </label>
        <label>
          {s["inq.phone"]}
          <input name="phone" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} autoComplete="tel" />
        </label>
      </div>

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

      <label>
        <span>{kind === "ASK" ? <>{s["inq.messageAsk"]} {req}</> : s["inq.message"]}</span>
        <textarea
          data-field="message" name="message" rows={kind === "ASK" ? 5 : 3} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)}
          placeholder={kind === "ASK" ? s["inq.messageAskPh"] : undefined} aria-invalid={inv("message")}
        />
      </label>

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
          </div>
        </fieldset>
      )}

      <div className="consent">
        <label className="chk">
          <input data-field="consent" type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} aria-invalid={inv("consent")} aria-describedby="inq-consent-ver" />
          <span>{s["inq.consent"]} {req}</span>
        </label>
        <button type="button" className="lnk" aria-expanded={consentOpen} aria-controls="inq-consent-full" onClick={() => setConsentOpen((v) => !v)}>
          {consentOpen ? s["inq.consentLess"] : s["inq.consentMore"]}
        </button>
        {consentOpen && <div id="inq-consent-full" className="cfull">{s["inq.consentFull"]}</div>}
        {cfg?.consentVersion ? <span id="inq-consent-ver" className="fine" translate="no">{fill(s["inq.consentVersion"], { v: cfg.consentVersion })}</span> : null}
      </div>

      {err && <p className="msg-err" role="alert" style={{ margin: 0 }}>{err.text}</p>}
      <button type="submit" className="go" disabled={busy || !cfg}>
        {!cfg ? s["inq.loading"] : busy ? s["inq.submitting"] : kind === "ASK" ? s["inq.submitAsk"] : s["inq.submit"]}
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
