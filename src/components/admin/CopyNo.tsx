"use client";

import { useState } from "react";

/** Prominent "물건 번호 R-00012" badge with a copy button (clipboard API, falls back to selecting the text). */
export function CopyNo({ no, big = false }: { no: string; big?: boolean }) {
  const [msg, setMsg] = useState<string | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(no);
      setMsg("복사했습니다");
    } catch {
      const el = document.getElementById(`no-${no}`);
      if (el) {
        const r = document.createRange();
        r.selectNodeContents(el);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(r);
      }
      setMsg("번호를 선택했습니다 · 길게 눌러 복사하세요");
    }
    setTimeout(() => setMsg(null), 2500);
  }
  return (
    <span className={`lno ${big ? "big" : ""}`}>
      <span className="lno-l">물건 번호</span>
      <b id={`no-${no}`} translate="no">{no}</b>
      <button type="button" className="mini sm" onClick={copy} aria-label={`물건 번호 ${no} 복사`}>복사</button>
      <span className="fine" role="status" aria-live="polite">{msg}</span>
    </span>
  );
}
