"use client";

import { useRef, useState } from "react";

export interface CarouselItem {
  id: string;
  kind: "photo" | "video";
  url: string;
  /** small version (480 px photo thumbnail). Slides other than the first show it until they are swiped to. */
  thumb?: string | null;
  poster: string | null;
  alt: string;
  /** visible category label for photo slides ("建筑外观") */
  caption?: string;
  /** 参考图片: illustrative photo/video (operator-set) → small overlay tag */
  isReference?: boolean;
}

/**
 * Swipeable 4:5 media carousel (CSS scroll-snap) with position dots. Videos have controls and preload only
 * metadata (first slide) or nothing — nothing autoplays on the detail page.
 * China-access rule: only the first (visible) slide loads the full photo; the others load their thumbnail and switch
 * to the full photo once the customer swipes to them, so a 6-photo item costs 1 full photo + 5 thumbnails at first.
 */
export function Carousel({ items, slideLabel, refLabel = "" }: { items: CarouselItem[]; slideLabel: string; refLabel?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [i, setI] = useState(0);
  const [seen, setSeen] = useState<ReadonlySet<number>>(() => new Set([0]));
  if (!items.length) return null;
  return (
    <div>
      <div
        className="carousel"
        ref={ref}
        tabIndex={0}
        aria-roledescription="carousel"
        onScroll={(e) => {
          const c = e.currentTarget;
          const n = Math.round(c.scrollLeft / Math.max(c.clientWidth, 1));
          if (n !== i) {
            setI(n);
            if (!seen.has(n)) setSeen((s) => new Set(s).add(n));
            c.querySelectorAll("video").forEach((v, k) => k !== n && v.pause());
          }
        }}
      >
        {items.map((m, k) =>
          m.kind === "video" ? (
            m.isReference ? (
              <figure key={m.id}>
                <video src={m.url} poster={m.poster ?? undefined} controls muted playsInline preload="none" aria-label={`${m.alt} · ${refLabel}`} />
                <span className="reftag">{refLabel}</span>
              </figure>
            ) : (
              <video key={m.id} src={m.url} poster={m.poster ?? undefined} controls muted playsInline preload="none" aria-label={m.alt} />
            )
          ) : (
            <figure key={m.id}>
              {/* eslint-disable-next-line @next/next/no-img-element -- own /api/media */}
              <img src={seen.has(k) || !m.thumb ? m.url : m.thumb} alt={m.isReference ? `${m.alt} · ${refLabel}` : m.alt} loading={k === 0 ? "eager" : "lazy"} decoding="async" />
              {m.caption && <figcaption className="chip" aria-hidden="true">{m.caption}</figcaption>}
              {m.isReference && <span className="reftag" aria-hidden="true">{refLabel}</span>}
            </figure>
          ),
        )}
      </div>
      {items.length > 1 && (
        <div className="dots" aria-live="polite">
          <span className="sr-only">{slideLabel.replace("{n}", String(i + 1)).replace("{total}", String(items.length))}</span>
          {items.map((m, k) => (
            <i key={m.id} className={k === i ? "on" : ""} aria-hidden="true" />
          ))}
        </div>
      )}
    </div>
  );
}
