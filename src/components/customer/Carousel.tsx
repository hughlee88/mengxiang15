"use client";

import { useRef, useState } from "react";

export interface CarouselItem {
  id: string;
  kind: "photo" | "video";
  url: string;
  poster: string | null;
  alt: string;
}

/**
 * Swipeable 4:5 media carousel (CSS scroll-snap) with position dots. Videos have controls and preload only
 * metadata — nothing autoplays on the detail page.
 */
export function Carousel({ items, slideLabel }: { items: CarouselItem[]; slideLabel: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [i, setI] = useState(0);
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
            c.querySelectorAll("video").forEach((v, k) => k !== n && v.pause());
          }
        }}
      >
        {items.map((m, k) =>
          m.kind === "video" ? (
            <video key={m.id} src={m.url} poster={m.poster ?? undefined} controls muted playsInline preload={k === 0 ? "metadata" : "none"} aria-label={m.alt} />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- own /api/media
            <img key={m.id} src={m.url} alt={m.alt} loading={k === 0 ? "eager" : "lazy"} decoding="async" />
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
