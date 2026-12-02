"use client";

import { useState } from "react";

/** Copies `value` (WeChat ID, coupon code) and announces the result. Falls back to a text selection hint. */
export function CopyButton({ value, label, done, failed, className = "pill" }: { value: string; label: string; done: string; failed: string; className?: string }) {
  const [msg, setMsg] = useState<string | null>(null);
  async function copy() {
    let ok = false;
    try {
      await navigator.clipboard.writeText(value);
      ok = true;
    } catch {
      // old WebViews (WeChat in-app browser): select the text so a long-press copy works
      ok = false;
    }
    setMsg(ok ? done : failed);
    setTimeout(() => setMsg(null), 2500);
  }
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      <button type="button" className={className} onClick={copy} aria-label={`${label}: ${value}`}>
        {label}
      </button>
      <span className="fine" role="status" aria-live="polite">{msg}</span>
    </span>
  );
}
