"use client";

import { useEffect, useRef } from "react";

/**
 * Feed video: shows the poster first, never preloads (preload="none"), and only loads/plays while at least
 * 60% visible (IntersectionObserver). Muted + playsInline so mobile browsers (iOS/WeChat) allow autoplay.
 * Skips autoplay for prefers-reduced-motion and Save-Data users (poster stays; tap opens the detail page).
 */
export function FeedVideo({ src, poster, label }: { src: string; poster: string | null; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v || typeof IntersectionObserver === "undefined") return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
    if (reduce || saveData) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting && e.intersectionRatio >= 0.6) {
            if (!v.getAttribute("src")) v.setAttribute("src", src);
            v.play().catch(() => {});
          } else if (!v.paused) {
            v.pause();
          }
        }
      },
      { threshold: [0, 0.6] },
    );
    io.observe(v);
    return () => io.disconnect();
  }, [src]);
  // src is attached lazily (not in markup) so nothing is fetched before the post scrolls into view
  return <video ref={ref} muted loop playsInline preload="none" poster={poster ?? undefined} aria-label={label} />;
}
