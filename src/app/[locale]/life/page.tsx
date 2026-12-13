import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { isLocale, t, translator, type Locale } from "@/i18n";
import { Footer, Header } from "@/components/customer/Header";
import { FeedFallback } from "@/components/customer/Feed";
import { one } from "@/components/customer/content";
import { listLifeNewsPublic } from "@/server/life-news";

export async function generateMetadata({ params }: PageProps<"/[locale]/life">): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? { title: t(locale, "jeju.title") } : {};
}

/**
 * 济州生活 / 제주 생활 (owner decision 2026-12-13): ADMIN-written short posts (title · ≤ 200 characters and / or one picture ·
 * hashtags), newest first; a hashtag opens the posts with that tag (?tag=). Pictures come from our own /api/public route —
 * no external scripts, hosts or embeds.
 */
export default async function LifePage({ params, searchParams }: PageProps<"/[locale]/life">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return (
    <>
      <Header locale={locale} active="life" />
      <main id="main">
        <Suspense fallback={<FeedFallback locale={locale} />}>
          <LifeBody locale={locale} searchParams={searchParams} />
        </Suspense>
      </main>
      <Footer locale={locale} />
    </>
  );
}

const dateText = (locale: Locale, iso: string) =>
  new Intl.DateTimeFormat(locale === "ko" ? "ko-KR" : "zh-CN", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));

async function LifeBody({ locale, searchParams }: { locale: Locale; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  await connection();
  const tr = translator(locale);
  const tag = (one(sp.tag) ?? "").replace(/^#+/, "").trim().slice(0, 20) || null;
  const items = await listLifeNewsPublic(locale === "ko" ? "ko" : "zh-CN", { tag });
  const base = `/${locale}/life`;
  return (
    <section className="sec" style={{ borderBottom: 0 }}>
      <h1 style={{ fontSize: 20, margin: "4px 0 6px" }}>{tr("jeju.title")}</h1>
      <p className="fine" style={{ marginTop: 0 }}>{tr("jeju.intro")}</p>
      {tag && (
        <p className="life-tagbar">
          <b>{tr("jeju.tagFilter", { tag })}</b> <Link href={base} prefetch={false}>{tr("jeju.all")}</Link>
        </p>
      )}
      {items.length === 0 ? (
        <div className="empty">{tr("jeju.empty")}</div>
      ) : (
        <ul className="life-list">
          {items.map((x, i) => (
            <li key={x.id} className="life-card">
              <h2>{x.title}</h2>
              {x.imageUrl && (
                // tap → the picture alone (zoomable in the phone browser); own /api/public image, no external host
                <a className="life-img" href={x.imageUrl} target="_blank" rel="noopener">
                  {/* eslint-disable-next-line @next/next/no-img-element -- own /api/public/life-news image */}
                  <img src={x.imageUrl} alt={x.title} loading={i < 2 ? "eager" : "lazy"} decoding="async" />
                </a>
              )}
              {x.body && <p>{x.body}</p>}
              <div className="life-meta">
                {x.tags.map((g) => (
                  <Link key={g} href={`${base}?tag=${encodeURIComponent(g)}`} prefetch={false} aria-current={g === tag ? "true" : undefined}>#{g}</Link>
                ))}
                <time dateTime={x.date}>{dateText(locale, x.date)}</time>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
