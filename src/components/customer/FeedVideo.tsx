"use client";

import { useEffect, useRef } from "react";

/** the feed video that is playing now — only one plays at a time */
let playing: HTMLVideoElement | null = null;

/** autoplay is off for prefers-reduced-motion and for the OS / browser data-saver signal (Save-Data) */
function autoplayAllowed(): boolean {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
  const c = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return !c?.saveData;
}

/**
 * Feed video: shows the poster first, never preloads (preload="none"), and plays muted + inline (iOS / WeChat allow
 * that) only while at least 50% visible (IntersectionObserver); it pauses when it scrolls out of view, and starting
 * one pauses any other (one at a time). No Wi-Fi-only rule (customers use eSIM or Wi-Fi). Reduced motion or
 * Save-Data: no autoplay — the poster stays and a tap opens the detail page as before.
 */
export function FeedVideo({ src, poster, label }: { src: string; poster: string | null; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v || typeof IntersectionObserver === "undefined" || !autoplayAllowed()) return;
    const stop = () => {
      if (!v.paused) v.pause();
      if (playing === v) playing = null;
    };
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting && e.intersectionRatio >= 0.5) {
            if (!autoplayAllowed()) return stop();
            if (playing && playing !== v) playing.pause();
            playing = v;
            if (!v.getAttribute("src")) v.setAttribute("src", src);
            v.play().catch(() => {});
          } else {
            stop();
          }
        }
      },
      { threshold: [0, 0.5, 1] },
    );
    io.observe(v);
    const onHide = () => document.hidden && stop();
    document.addEventListener("visibilitychange", onHide);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", onHide);
      stop();
    };
  }, [src]);
  // src is attached lazily (not in markup) so nothing is fetched before the post scrolls into view
  return <video ref={ref} muted loop playsInline preload="none" poster={poster ?? undefined} aria-label={label} />;
}
