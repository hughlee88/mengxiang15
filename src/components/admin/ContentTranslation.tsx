"use client";

import { useState } from "react";
import { CONTENT_EXTRA_FIELDS, type ContentType } from "@/lib/content-fields";
import { api } from "./api";
import { ErrorBox, MissingList } from "./ErrorBox";
import { REVIEW_KO, SOURCE_KO } from "./labels";
import { MT_DRAFT_KO, MtDraftBadge, StaleBadge } from "./TranslationPanel";
import { useFlash } from "./flash";
import type { StaffContent } from "./ContentEditor";

type Lang = "zh-CN" | "en";
const LANG_KO: Record<Lang, string> = { "zh-CN": "중국어(간체)", en: "영어" };

/**
 * 번역 검수 for content (title / desc / tags + type extra fields such as 하자 설명, 일정, 혜택): Korean original (read-only) beside
 * the zh-CN / en editor. ADMIN + INTERPRETER edit and set the review status; only "published" text reaches customers.
 */
export function ContentTranslation({ item, slug, onChange }: { item: StaffContent; slug: string; onChange: (c: StaffContent) => void }) {
  const [lang, setLang] = useState<Lang>("zh-CN");
  const [, setOk] = useFlash(`ctr:${lang}`);
  return (
    <section className="asec" aria-labelledby="c-tr">
      <h2 id="c-tr">번역 · 검수 <span className="lock">플랫폼·통역원</span></h2>
      <div className="acts-row" role="group" aria-label="번역 언어" style={{ marginBottom: 10 }}>
        {(["zh-CN", "en"] as Lang[]).map((x) => {
          const r = item.i18n[x];
          return (
            <button key={x} className={`mini ${lang === x ? "pri" : ""}`} aria-pressed={lang === x} onClick={() => { setLang(x); setOk(null); }}>
              {LANG_KO[x]} · {r ? REVIEW_KO[r.reviewStatus] : "없음"}
              {r?.stale ? " · 재검수 필요" : ""}
              {r?.source === "machine" && r.reviewStatus === "draft" ? " · 자동 번역 초안" : ""}
              {r?.machineSuggestion ? " · 새 자동 번역" : ""}
            </button>
          );
        })}
      </div>
      <Form key={`${lang}:${item.i18n[lang]?.updatedAt ?? "new"}`} item={item} slug={slug} lang={lang} onChange={onChange} />
    </section>
  );
}

function Form({ item, slug, lang, onChange }: { item: StaffContent; slug: string; lang: Lang; onChange: (c: StaffContent) => void }) {
  const type = item.type as ContentType;
  const defs = CONTENT_EXTRA_FIELDS[type];
  const ko = item.i18n.ko;
  const cur = item.i18n[lang];
  const can = item.canEditTranslations;
  const sep = lang === "zh-CN" ? "，" : ", ";
  const [ok, setOk] = useFlash(`ctr:${lang}`);
  const [title, setTitle] = useState(cur?.title ?? "");
  const [desc, setDesc] = useState(cur?.desc ?? "");
  const [tags, setTags] = useState((cur?.tags ?? []).join(sep));
  const [extra, setExtra] = useState<Record<string, string>>(() => ({ ...(cur?.extra ?? {}) }));
  const [review, setReview] = useState<string>(cur?.reviewStatus ?? "draft");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const htmlLang = lang;
  const koExtra = ko?.extra ?? {};

  const missing = [
    ...(!title.trim() ? [{ key: "title", label: "제목" }] : []),
    ...(ko?.desc.trim() && !desc.trim() ? [{ key: "desc", label: "소개" }] : []),
    ...defs.filter((f) => koExtra[f.key] && !extra[f.key]?.trim()).map((f) => ({ key: `extra.${f.key}`, label: f.ko })),
  ];

  async function save() {
    setErr(null);
    setOk(null);
    const tagList = tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    if (tagList.length > 8) return setErr(new Error("태그는 8개까지 입력할 수 있습니다."));
    const ex: Record<string, string | null> = {};
    for (const f of defs) ex[f.key] = extra[f.key]?.trim() || null;
    setBusy(true);
    try {
      const next = await api<StaffContent>(`/api/content/${slug}/${item.id}/i18n/${lang}`, {
        method: "PUT",
        json: { title: title.trim(), desc, tags: tagList, extra: ex, reviewStatus: review },
      });
      setOk(`${LANG_KO[lang]} 저장했습니다 · ${REVIEW_KO[next.i18n[lang]?.reviewStatus ?? "draft"]}`);
      onChange(next);
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  }

  const sug = cur?.machineSuggestion ?? null;
  return (
    <div>
      <h3 style={{ marginTop: 0 }}>
        {LANG_KO[lang]}
        {cur && <span className="fine" style={{ fontWeight: 400 }}> · {SOURCE_KO[cur.source] ?? cur.source} · {REVIEW_KO[cur.reviewStatus]}</span>}
      </h3>
      <p className="badges" style={{ margin: "0 0 8px" }}>
        <StaleBadge show={!!cur?.stale} />
        <MtDraftBadge row={cur} />
      </p>
      {!can && <p className="fine">번역문은 플랫폼 운영자·통역원만 수정할 수 있습니다 (보기 전용).</p>}
      {sug && (
        <div className="sugg" role="region" aria-label={`${LANG_KO[lang]} 새 자동 번역`} style={{ marginBottom: 12 }}>
          <b>새 자동 번역 <span className="bd mt">{MT_DRAFT_KO}</span></b>
          <span className="fine">한국어 원문이 바뀌어 새로 만든 자동 번역입니다 ({new Date(sug.createdAt).toLocaleString("ko-KR")}). 적용해도 저장하기 전까지는 바뀌지 않습니다.</span>
          {[["제목", title, sug.title], ["소개", desc, sug.desc], ["태그", tags, sug.tags.join(sep)], ...defs.map((f) => [f.ko, extra[f.key] ?? "", sug.extra?.[f.key] ?? ""])].map(([l, c, m]) => (
            <div key={l} className="side" style={{ gap: 8 }}>
              <div><div className="fine">{l} · 현재</div><div className="ro" lang={htmlLang}>{c || "(없음)"}</div></div>
              <div><div className="fine">{l} · 자동 번역</div><div className="ro" lang={htmlLang}>{m || "(없음)"}</div></div>
            </div>
          ))}
          {can && (
            <div className="acts-row">
              <button
                className="mini"
                onClick={() => {
                  setTitle(sug.title);
                  setDesc(sug.desc);
                  setTags(sug.tags.join(sep));
                  setExtra((x) => ({ ...x, ...(sug.extra ?? {}) }));
                  setOk("자동 번역을 입력란에 적용했습니다. 확인 후 저장하세요 (아직 저장되지 않았습니다).");
                }}
              >
                자동 번역 적용
              </button>
            </div>
          )}
        </div>
      )}
      <div style={{ display: "grid", gap: 10 }}>
        {(
          [
            ["title", "제목", ko?.title ?? "", title, setTitle, 100, false],
            ["desc", "소개", ko?.desc ?? "", desc, setDesc, 3000, true],
            ["tags", "태그 (쉼표로 구분, 8개까지)", (ko?.tags ?? []).join(", "), tags, setTags, 400, false],
          ] as const
        ).map(([k, label, src, val, set, max, multi]) => (
          <div key={k} className="side" style={{ gap: 8 }}>
            <div>
              <div className="fine">{label} · 한국어 원문</div>
              <div className="ro" lang="ko">{src || "(없음)"}</div>
            </div>
            <label htmlFor={`ctr-${lang}-${k}`}>
              {label} · {LANG_KO[lang]}
              {multi ? (
                <textarea id={`ctr-${lang}-${k}`} lang={htmlLang} rows={5} maxLength={max} value={val} disabled={!can} onChange={(e) => set(e.target.value)} />
              ) : (
                <input id={`ctr-${lang}-${k}`} lang={htmlLang} maxLength={max} value={val} disabled={!can} onChange={(e) => set(e.target.value)} />
              )}
            </label>
          </div>
        ))}
        {defs.map((f) => {
          const src = koExtra[f.key] ?? "";
          const empty = !!src && !extra[f.key]?.trim();
          const id = `ctr-${lang}-x-${f.key}`;
          return (
            <div key={f.key} className="side" style={{ gap: 8 }}>
              <div>
                <div className="fine">{f.ko} · 한국어 원문</div>
                <div className="ro" lang="ko">{src || "(없음)"}</div>
              </div>
              <label htmlFor={id} style={empty ? { color: "var(--errInk)" } : undefined}>
                {f.ko} · {LANG_KO[lang]}{empty ? " *미번역" : ""}
                <textarea id={id} lang={htmlLang} rows={f.max > 200 ? 4 : 2} maxLength={f.max} value={extra[f.key] ?? ""} disabled={!can} aria-invalid={empty || undefined} onChange={(e) => setExtra((x) => ({ ...x, [f.key]: e.target.value }))} />
              </label>
            </div>
          );
        })}
      </div>
      {can && (
        <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
          <label htmlFor={`ctr-review-${lang}`}>
            검수 상태
            <select id={`ctr-review-${lang}`} value={review} onChange={(e) => setReview(e.target.value)}>
              <option value="draft">번역 초안 (고객 화면 비공개)</option>
              <option value="reviewed">검수 완료 (아직 비공개)</option>
              <option value="published">공개 (고객 화면에 표시)</option>
            </select>
          </label>
          <MissingList items={missing} title="공개 전에 번역해야 할 항목" live={false} />
          <div className="acts-row">
            <button className="mini pri" onClick={save} disabled={busy}>{busy ? "저장 중…" : `${LANG_KO[lang]} 저장`}</button>
            {ok && <span className="msg-ok" role="status">{ok}</span>}
          </div>
        </div>
      )}
      <ErrorBox error={err} />
      <p className="fine">항목이 &lsquo;공개&rsquo; 상태이고 번역이 &lsquo;공개&rsquo;로 검수되어야 그 언어 고객 화면에 나옵니다. 영어 번역이 없으면 영어 화면에는 중국어가 표시됩니다.</p>
    </div>
  );
}
