"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { fillCount } from "@/i18n/plural";
import { useRouter } from "next/navigation";
import type { Locale } from "@/i18n";
import type { listFavorites, myInquiries, myOrders } from "@/server/commerce/me";
import { readableWon, wonFor } from "./format";
import { inquiryRef } from "@/lib/inquiry-ref";
import type { MyPageStrings } from "./MyPageKeys";
import { saveResubmit, type ResubmitPrefill } from "./MyPageResubmit";

type S = MyPageStrings;
type Favs = Awaited<ReturnType<typeof listFavorites>>;
type Fav = Favs["items"][number];
type Inqs = Awaited<ReturnType<typeof myInquiries>>;
type Inq = Inqs["items"][number];
type Orders = Awaited<ReturnType<typeof myOrders>>;
type Order = Orders["items"][number];
type Tab = "fav" | "inq" | "orders";
const TABS: Tab[] = ["fav", "inq", "orders"];

/** the public card fields the list needs (listing card or content card) */
interface Card {
  text?: { title?: string; lang?: string };
  cover?: { kind: string; url: string; thumbUrl?: string | null } | null;
  posterUrl?: string | null;
  sec?: "rent" | "estate";
  dealType?: string | null;
  deposit?: number | null;
  rent?: number | null;
  sale?: number | null;
  price?: number | null;
}

const fill = (tpl: string, v: Record<string, string | number>) => tpl.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));
const todayKst = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const DETAIL_PATH: Record<string, string> = { listing: "listings", shop: "shop", tour: "tour", travel: "travel", partner: "ad" };
const TARGET_PATH: Record<string, string> = { listing: "listings", shop_item: "shop", travel_product: "travel", tour: "tour", partner: "ad" };
const HTML_LANG: Record<Locale, string> = { "zh-CN": "zh-CN", ko: "ko" };

class HttpErr extends Error {
  constructor(public status: number) {
    super(String(status));
  }
}
async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(path, { credentials: "same-origin" });
  if (!r.ok) throw new HttpErr(r.status);
  return ((await r.json()) as { data: T }).data;
}

/**
 * 고객 마이페이지 (HANDOFF 2.5): 我的收藏 (remove) · 我的咨询 (status, 再次提交 for RENT / SHOP / TOUR when canResubmit)
 * · 我的订单 (status / refund). Logged-in customers only; others get a login link that comes back here.
 */
export function MyPage({ locale, s }: { locale: Locale; s: S }) {
  const router = useRouter();
  const [me, setMe] = useState<{ nickname: string | null; wechatId: string | null } | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>("fav");

  useEffect(() => {
    const h = window.location.hash.slice(1) as Tab;
    const t = setTimeout(() => TABS.includes(h) && setTab(h), 0);
    fetch("/api/auth/me", { credentials: "same-origin" })
      .then((r) => r.json())
      .then((j) => {
        const u = j?.data?.user;
        // PIN from before the 6-digit rule: the server closes 我的 APIs until a new PIN is set (login page shows the form)
        if (u?.role === "CUSTOMER" && u.mustChangePin) {
          window.location.replace(`/${locale}/login?next=${encodeURIComponent(`/${locale}/me`)}`);
          return;
        }
        setMe(u?.role === "CUSTOMER" ? u : null);
      })
      .catch(() => setMe(null));
    return () => clearTimeout(t);
  }, [locale]);

  const pick = (t: Tab) => {
    setTab(t);
    history.replaceState(null, "", `#${t}`);
  };

  if (me === undefined) return <div className="empty" role="status" aria-busy="true">{s["me.loading"]}</div>;
  if (me === null) {
    return (
      <div className="empty">
        <p>{s["me.loginNeeded"]}</p>
        <Link className="go" href={`/${locale}/login?next=${encodeURIComponent(`/${locale}/me`)}`}>{s["me.loginBtn"]}</Link>
      </div>
    );
  }
  const label: Record<Tab, string> = { fav: s["me.tabFav"], inq: s["me.tabInq"], orders: s["me.tabOrders"] };
  return (
    <>
      <div className="sec cm-mehead">
        <h1>{s["me.title"]}</h1>
        <span className="fine">{fill(s["me.hello"], { name: me.nickname || me.wechatId || "" })}</span>
        <button
          type="button"
          className="lnk"
          onClick={async () => {
            await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
            router.push(`/${locale}`);
          }}
        >
          {s["auth.logout"]}
        </button>
      </div>
      <div className="cm-tabs" role="tablist" aria-label={s["me.title"]}>
        {TABS.map((t) => (
          <button key={t} type="button" role="tab" id={`me-tab-${t}`} aria-selected={tab === t} aria-controls={`me-panel-${t}`} tabIndex={tab === t ? 0 : -1} onClick={() => pick(t)}
            onKeyDown={(e) => {
              const i = TABS.indexOf(t);
              const n = e.key === "ArrowRight" ? TABS[(i + 1) % 3] : e.key === "ArrowLeft" ? TABS[(i + 2) % 3] : null;
              if (n) {
                pick(n);
                document.getElementById(`me-tab-${n}`)?.focus();
              }
            }}
          >
            {label[t]}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`me-panel-${tab}`} aria-labelledby={`me-tab-${tab}`}>
        {tab === "fav" ? <Favorites locale={locale} s={s} /> : tab === "inq" ? <Inquiries locale={locale} s={s} /> : <OrdersList locale={locale} s={s} />}
      </div>
    </>
  );
}

function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    getJson<T>(path).then(
      (d) => {
        if (!live) return;
        setData(d);
        setErr(false);
      },
      () => live && setErr(true),
    );
    return () => {
      live = false;
    };
  }, [path, n]);
  const retry = useCallback(() => setN((x) => x + 1), []);
  return { data, setData, err, retry };
}

function State({ s, err, retry }: { s: S; err: boolean; retry: () => void }) {
  if (err)
    return (
      <div className="empty" role="alert">
        <p>{s["me.error"]}</p>
        <button type="button" className="go alt" onClick={retry}>{s["me.retry"]}</button>
      </div>
    );
  return <div className="empty" role="status" aria-busy="true">{s["me.loading"]}</div>;
}

/** listing prices use the customer money format (150万韩元 / 150만 원); shop / tour too (owner 2026-12-13: one won format everywhere) */
function priceOf(c: Card, s: S, locale: Locale): string {
  if (c.sec) {
    const won = wonFor(locale);
    if (c.dealType === "SALE") return c.sale ? won(c.sale) : s["price.saleNegotiable"];
    if (c.sec === "rent" || c.dealType === "MONTHLY" || c.dealType === "LEASE") {
      const main = c.rent ? fill(s["price.perMonth"], { amount: won(c.rent) }) : s["price.rentNegotiable"];
      return c.deposit !== null && c.deposit !== undefined ? `${main} · ${fill(s["price.deposit"], { amount: won(c.deposit) })}` : main;
    }
    return c.deposit ? won(c.deposit) : s["price.negotiable"];
  }
  return c.price ? readableWon(c.price, locale) : "";
}

function Thumb({ c, alt }: { c: Card | null; alt: string }) {
  const src = c ? (c.cover?.kind === "photo" ? (c.cover.thumbUrl ?? c.cover.url) : (c.posterUrl ?? null)) : null;
  // eslint-disable-next-line @next/next/no-img-element -- own /api/media, small thumbnail
  return src ? <img src={src} alt={alt} loading="lazy" decoding="async" /> : <span className="noph" aria-hidden="true" />;
}

function Favorites({ locale, s }: { locale: Locale; s: S }) {
  const { data, setData, err, retry } = useLoad<Favs>(`/api/me/favorites?lang=${locale}`);
  const [busy, setBusy] = useState<string | null>(null);
  if (!data) return <State s={s} err={err} retry={retry} />;
  if (!data.items.length) return <div className="empty">{s["me.emptyFav"]}</div>;
  async function remove(f: Fav) {
    setBusy(`${f.type}:${f.id}`);
    try {
      const r = await fetch(`/api/me/favorites?type=${f.type}&id=${encodeURIComponent(f.id)}`, { method: "DELETE", credentials: "same-origin" });
      if (r.ok) setData((d) => (d ? { items: d.items.filter((x) => !(x.type === f.type && x.id === f.id)) } : d));
    } finally {
      setBusy(null);
    }
  }
  return (
    <ul className="cm-list">
      {data.items.map((f) => {
        const c = (f.item ?? null) as Card | null;
        const title = c?.text?.title ?? s["me.unavailable"];
        const typeLabel = s[`me.type.${f.type}` as keyof S] ?? f.type;
        const href = f.available ? `/${locale}/${DETAIL_PATH[f.type]}/${f.id}` : null;
        const body = (
          <>
            <Thumb c={c} alt={title} />
            <span className="cm-li-t">
              <small>{typeLabel}{!f.available ? ` · ${s["me.unavailable"]}` : ""}</small>
              <b lang={c?.text?.lang}>{title}</b>
              {c && <span className="fine">{priceOf(c, s, locale)}</span>}
            </span>
          </>
        );
        return (
          <li key={`${f.type}:${f.id}`} className="cm-li">
            {href ? <Link className="cm-li-main" href={href} prefetch={false}>{body}</Link> : <div className="cm-li-main">{body}</div>}
            <button type="button" className="ib cm-heart on" aria-label={fill(s["me.removeOf"], { title })} disabled={busy === `${f.type}:${f.id}`} onClick={() => remove(f)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 8 3.4 4.5 6.9 4.5c2 0 3.6 1.1 5.1 3 1.5-1.9 3.1-3 5.1-3 3.5 0 5.5 3.5 4.2 6.8-1.8 4.6-9.3 9.2-9.3 9.2z" /></svg>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function dateText(locale: Locale, iso: string | null) {
  return iso ? new Date(iso).toLocaleDateString(HTML_LANG[locale], { timeZone: "Asia/Seoul" }) : "";
}

function prefillOf(i: Inq): ResubmitPrefill | null {
  if (!i.target?.id || !(i.kind === "RENT" || i.kind === "SHOP" || i.kind === "TOUR")) return null;
  const today = todayKst();
  const d = (i.details ?? null) as { date?: unknown } | null;
  const date = typeof d?.date === "string" ? d.date : i.checkIn;
  return {
    kind: i.kind, target: i.target.id,
    moveIn: i.kind === "RENT" && i.checkIn && i.checkIn >= today ? i.checkIn : null,
    stayMonths: i.stayMonths, stayDays: i.stayMonths ? null : i.stayDays, people: i.people,
    date: i.kind === "TOUR" && date && date >= today ? date : null,
    message: i.note,
  };
}

function Inquiries({ locale, s }: { locale: Locale; s: S }) {
  const { data, err, retry } = useLoad<Inqs>(`/api/me/inquiries?lang=${locale}`);
  if (!data) return <State s={s} err={err} retry={retry} />;
  if (!data.items.length) return <div className="empty">{s["me.emptyInq"]}</div>;
  return (
    <ul className="cm-list">
      {data.items.map((i) => {
        const title = i.target ? (i.target.title ?? s["me.unavailable"]) : s["me.noTarget"];
        const path = i.target?.type ? TARGET_PATH[i.target.type] : null;
        const href = i.target?.available && path ? `/${locale}/${path}/${i.target.id}` : null;
        const pre = prefillOf(i);
        const facts = [
          i.checkIn && i.kind === "RENT" ? fill(s["me.moveIn"], { date: i.checkIn }) : "",
          i.stayMonths ? fillCount(s, "me.stayMonths", { n: i.stayMonths }) : i.stayDays ? fillCount(s, "me.stayDays", { n: i.stayDays }) : "",
          i.kind === "TOUR" && (typeof (i.details as { date?: unknown } | null)?.date === "string" || i.checkIn)
            ? fill(s["me.date"], { date: String((i.details as { date?: string } | null)?.date ?? i.checkIn) }) : "",
          i.people ? fillCount(s, "me.people", { n: i.people }) : "",
        ].filter(Boolean);
        return (
          <li key={i.id} className="cm-card">
            <div className="row">
              <small className="fine">{s[`me.kind.${i.kind}` as keyof S] ?? i.kind}</small>
              <span className={`cm-st cm-st-${i.status}`}>{s[`me.inqStatus.${i.status}` as keyof S] ?? i.status}</span>
            </div>
            {href ? <Link href={href} prefetch={false} className="cm-ttl">{title}</Link> : <b className="cm-ttl">{title}</b>}
            {facts.length > 0 && <span className="fine">{facts.join(" · ")}</span>}
            {i.note && <p className="cm-note">{i.note}</p>}
            <span className="fine">
              {fill(s["me.submittedAt"], { date: dateText(locale, i.createdAt) })} · <span translate="no">{fill(s["inq.done.ref"], { ref: inquiryRef(i.id) })}</span>
            </span>
            {pre && path && (i.canResubmit ? (
              <Link
                className="go alt cm-btn"
                href={`/${locale}/${path}/${pre.target}#intent`}
                prefetch={false}
                aria-label={fill(s["me.resubmitOf"], { title })}
                onClick={() => saveResubmit(pre)}
              >
                {s["me.resubmit"]}
              </Link>
            ) : (
              <span className="fine">{s["me.cantResubmit"]}</span>
            ))}
          </li>
        );
      })}
    </ul>
  );
}

function OrdersList({ locale, s }: { locale: Locale; s: S }) {
  const { data, err, retry } = useLoad<Orders>(`/api/me/orders?lang=${locale}`);
  if (!data) return <State s={s} err={err} retry={retry} />;
  return (
    <>
      <p className="note">{s["me.ordersNote"]}</p>
      {!data.items.length ? (
        <div className="empty">{s["me.emptyOrders"]}</div>
      ) : (
        <ul className="cm-list">
          {data.items.map((o: Order) => {
            const title = o.item.title ?? s["me.unavailable"];
            const href = o.item.available ? `/${locale}/${o.item.type === "shop" ? "shop" : "travel"}/${o.item.id}` : null;
            return (
              <li key={o.orderNo} className="cm-card">
                <div className="row">
                  <small className="fine">{fill(s["me.orderNo"], { no: o.orderNo })}</small>
                  <span className={`cm-st cm-os-${o.status}`}>{s[`me.orderStatus.${o.status}` as keyof S] ?? o.status}</span>
                </div>
                {href ? <Link href={href} prefetch={false} className="cm-ttl">{title}</Link> : <b className="cm-ttl">{title}</b>}
                <span className="price">{readableWon(o.amount, locale)} <small>{fill(s["me.qty"], { n: o.qty })}</small></span>
                {o.serviceDate && <span className="fine">{fill(s["me.serviceDate"], { date: o.serviceDate })}</span>}
                {o.refundAmount > 0 && <span className="fine warnt">{fill(s["me.refund"], { amount: readableWon(o.refundAmount, locale) })}</span>}
                <span className="fine">{fill(s["me.orderedAt"], { date: dateText(locale, o.createdAt) })}</span>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
