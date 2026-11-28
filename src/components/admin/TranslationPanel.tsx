"use client";

import { useState } from "react";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { REVIEW_KO, SOURCE_KO } from "./labels";
import type { StaffListing } from "./ListingEditor";

type Lang = "zh-CN" | "en";
const LANG_KO: Record<Lang, string> = { "zh-CN": "중국어(간체)", en: "영어" };

/**
 * 번역 검수: Korean original (read-only) side by side with the zh-CN / en editor.
 * ADMIN + INTERPRETER edit and set reviewStatus; only "published" text is shown to customers.
 */
export function TranslationPanel({
  l, canTranslate, canReview, onChange,
}: {
  l: StaffListing;
  canTranslate: boolean;
  canReview: boolean;
  onChange: (l: StaffListing) => void;
}) {
  const [lang, setLang] = useState<Lang>("zh-CN");
  const [ok, setOk] = useState<string | null>(null);
  const ko = l.i18n.ko;
  return (
    <section className="asec" aria-labelledby="s-tr">
      <h2 id="s-tr">번역 · 검수 <span className="lock">플랫폼·통역원</span></h2>
      <div className="acts-row" role="group" aria-label="번역 언어" style={{ marginBottom: 10 }}>
        {(["zh-CN", "en"] as Lang[]).map((x) => (
          <button key={x} className={`mini ${lang === x ? "pri" : ""}`} aria-pressed={lang === x} onClick={() => { setLang(x); setOk(null); }}>
            {LANG_KO[x]} · {l.i18n[x] ? REVIEW_KO[l.i18n[x]!.reviewStatus] : "없음"}
          </button>
        ))}
      </div>
      <div className="side">
        <div>
          <h3 style={{ marginTop: 0 }}>한국어 원문</h3>
          <div style={{ display: "grid", gap: 8 }}>
            <div><div className="fine">제목</div><div className="ro">{ko?.title || "(없음)"}</div></div>
            <div><div className="fine">소개문</div><div className="ro" style={{ minHeight: 120 }}>{ko?.desc || "(없음)"}</div></div>
            <div><div className="fine">태그</div><div className="ro">{ko?.tags.length ? ko.tags.join(", ") : "(없음)"}</div></div>
          </div>
        </div>
        <TranslationForm key={`${lang}:${l.i18n[lang]?.updatedAt ?? "new"}`} l={l} lang={lang} canTranslate={canTranslate} canReview={canReview} onChange={onChange} ok={ok} setOk={setOk} />
      </div>
    </section>
  );
}

function TranslationForm({
  l, lang, canTranslate, canReview, onChange, ok, setOk,
}: {
  l: StaffListing;
  lang: Lang;
  canTranslate: boolean;
  canReview: boolean;
  onChange: (l: StaffListing) => void;
  ok: string | null;
  setOk: (s: string | null) => void;
}) {
  const cur = l.i18n[lang];
  const [title, setTitle] = useState(cur?.title ?? "");
  const [desc, setDesc] = useState(cur?.desc ?? "");
  const [tags, setTags] = useState((cur?.tags ?? []).join(lang === "zh-CN" ? "，" : ", "));
  const [review, setReview] = useState<string>(cur?.reviewStatus ?? "draft");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const htmlLang = lang === "zh-CN" ? "zh-CN" : "en";

  async function save() {
    setErr(null);
    setOk(null);
    const tagList = tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    if (tagList.length > 8) {
      setErr(new Error("태그는 8개까지 입력할 수 있습니다."));
      return;
    }
    if (review === "published" && !title.trim()) {
      setErr(new Error("제목 없이 공개할 수 없습니다."));
      return;
    }
    setBusy(true);
    try {
      const next = await api<StaffListing>(`/api/listings/${l.id}/i18n/${lang}`, {
        method: "PUT",
        json: { title, desc, tags: tagList, ...(canReview ? { reviewStatus: review } : {}) },
      });
      setOk(`${LANG_KO[lang]} 저장했습니다 · ${REVIEW_KO[next.i18n[lang]?.reviewStatus ?? "draft"]}`);
      onChange(next);
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  }

  const dis = !canTranslate;
  return (
    <div>
      <h3 style={{ marginTop: 0 }}>
        {LANG_KO[lang]}
        {cur && (
          <span className="fine" style={{ fontWeight: 400 }}>
            {" "}· {SOURCE_KO[cur.source] ?? cur.source} · {REVIEW_KO[cur.reviewStatus]}
            {cur.reviewedAt && ` · 검수 ${new Date(cur.reviewedAt).toLocaleString("ko-KR")}`}
          </span>
        )}
      </h3>
      {!canTranslate && <p className="fine">번역문은 플랫폼 운영자·통역원만 수정할 수 있습니다 (보기 전용).</p>}
      <div style={{ display: "grid", gap: 8 }}>
        <label htmlFor={`tr-title-${lang}`}>제목<input id={`tr-title-${lang}`} lang={htmlLang} maxLength={100} value={title} disabled={dis} onChange={(e) => setTitle(e.target.value)} /></label>
        <label htmlFor={`tr-desc-${lang}`}>소개문<textarea id={`tr-desc-${lang}`} lang={htmlLang} rows={6} maxLength={3000} value={desc} disabled={dis} onChange={(e) => setDesc(e.target.value)} /></label>
        <label htmlFor={`tr-tags-${lang}`}>태그 (쉼표로 구분, 8개까지)<input id={`tr-tags-${lang}`} lang={htmlLang} value={tags} disabled={dis} onChange={(e) => setTags(e.target.value)} /></label>
        {canReview && (
          <label htmlFor={`tr-review-${lang}`}>
            검수 상태
            <select id={`tr-review-${lang}`} value={review} onChange={(e) => setReview(e.target.value)}>
              <option value="draft">번역 초안 (고객 화면 비공개)</option>
              <option value="reviewed">검수 완료 (아직 비공개)</option>
              <option value="published">공개 (고객 화면에 표시)</option>
            </select>
          </label>
        )}
        {canTranslate && (
          <div className="acts-row">
            <button className="mini pri" onClick={save} disabled={busy}>{busy ? "저장 중…" : `${LANG_KO[lang]} 저장`}</button>
            {ok && <span className="msg-ok" role="status">{ok}</span>}
          </div>
        )}
        <ErrorBox error={err} />
        <p className="fine">매물이 &lsquo;공개&rsquo; 상태이고 번역이 &lsquo;공개&rsquo;로 검수되어야 고객 화면에 나옵니다. 영어 번역이 없으면 영어 화면에는 중국어가 표시됩니다.</p>
      </div>
    </div>
  );
}
