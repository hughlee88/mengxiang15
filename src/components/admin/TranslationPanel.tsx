"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { ErrorBox, MissingList } from "./ErrorBox";
import { REVIEW_KO, SOURCE_KO } from "./labels";
import type { StaffListing } from "./ListingEditor";
import { useFlash } from "./flash";

type Lang = "zh-CN" | "en";
const LANG_KO: Record<Lang, string> = { "zh-CN": "중국어(간체)", en: "영어" };
const STALE_KO = "원문 변경됨 · 재검수 필요";
export const MT_DRAFT_KO = "자동 번역 초안 · 검수 필요";

/** machine draft that no interpreter has reviewed yet */
export function MtDraftBadge({ row }: { row: { source: string; reviewStatus: string } | null | undefined }) {
  if (!row || row.source !== "machine" || row.reviewStatus !== "draft") return null;
  return <span className="bd mt">{MT_DRAFT_KO}</span>;
}

export function StaleBadge({ show }: { show: boolean }) {
  if (!show) return null;
  return <span className="bd pending">{STALE_KO}</span>;
}

/**
 * 번역 검수: Korean original (read-only) side by side with the zh-CN / en editor.
 * ADMIN + INTERPRETER edit and set reviewStatus; only "published" text is shown to customers.
 * Also holds the free-text legal/est field translations and the office translation for the same language.
 */
export function TranslationPanel({
  l, canTranslate, canReview, canTranslateOffice, onChange,
}: {
  l: StaffListing;
  canTranslate: boolean;
  canReview: boolean;
  canTranslateOffice: boolean;
  onChange: (l: StaffListing) => void;
}) {
  const [lang, setLang] = useState<Lang>("zh-CN");
  const [, setOk] = useFlash(`tr:${lang}`);
  const ko = l.i18n.ko;
  const reload = useCallback(async () => onChange(await api<StaffListing>(`/api/listings/${l.id}`)), [l.id, onChange]);
  return (
    <section className="asec" aria-labelledby="s-tr">
      <h2 id="s-tr">번역 · 검수 <span className="lock">플랫폼·통역원</span></h2>
      <div className="acts-row" role="group" aria-label="번역 언어" style={{ marginBottom: 10 }}>
        {(["zh-CN", "en"] as Lang[]).map((x) => (
          <button key={x} className={`mini ${lang === x ? "pri" : ""}`} aria-pressed={lang === x} onClick={() => { setLang(x); setOk(null); }}>
            {LANG_KO[x]} · {l.i18n[x] ? REVIEW_KO[l.i18n[x]!.reviewStatus] : "없음"}
            {l.i18n[x]?.stale ? " · 재검수 필요" : l.translationMissing[x].some((m) => m.reason === "stale") ? " · 원문 변경 항목 있음" : ""}
            {l.i18n[x]?.source === "machine" && l.i18n[x]?.reviewStatus === "draft" ? " · 자동 번역 초안" : ""}
            {l.i18n[x]?.machineSuggestion ? " · 새 자동 번역" : ""}
          </button>
        ))}
      </div>
      <TranslationForm key={`${lang}:${l.i18n[lang]?.updatedAt ?? "new"}`} l={l} lang={lang} ko={ko} canTranslate={canTranslate} canReview={canReview} onChange={onChange} />
      <OfficeTranslation key={`office:${lang}:${l.officeId}`} officeId={l.officeId} lang={lang} canEdit={canTranslateOffice} onSaved={reload} />
    </section>
  );
}

function TranslationForm({
  l, lang, ko, canTranslate, canReview, onChange,
}: {
  l: StaffListing;
  lang: Lang;
  ko: StaffListing["i18n"]["ko"];
  canTranslate: boolean;
  canReview: boolean;
  onChange: (l: StaffListing) => void;
}) {
  const cur = l.i18n[lang];
  const [ok, setOk] = useFlash(`tr:${lang}`);
  const [title, setTitle] = useState(cur?.title ?? "");
  const [desc, setDesc] = useState(cur?.desc ?? "");
  const [tags, setTags] = useState((cur?.tags ?? []).join(lang === "zh-CN" ? "，" : ", "));
  const [fields, setFields] = useState<Record<string, string>>(() => ({ ...(cur?.fields ?? {}) }));
  const [review, setReview] = useState<string>(cur?.reviewStatus ?? "draft");
  /** fields whose unchanged translation the translator keeps for the new Korean value (sent as confirmFields) */
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const htmlLang = lang === "zh-CN" ? "zh-CN" : "en";
  const need = l.translatableFields.filter((f) => f.needsTranslation);
  const asIs = l.translatableFields.filter((f) => !f.needsTranslation);

  // live: listing fields still empty in this form + office fields the server reports (office translation is edited below)
  // per-field staleness (server): translation made from an older Korean value. Editing the translation or confirming it resolves it.
  const staleOf = (key: string) => l.translationMissing[lang].find((m) => m.key === key && m.reason === "stale") ?? null;
  const stillStale = (key: string) => !!staleOf(key) && (fields[key] ?? "") === (cur?.fields[key] ?? "") && !confirmed.includes(key);
  const missingNow = [
    ...need.filter((f) => !fields[f.key]?.trim()).map((f) => ({ key: f.key, label: `${f.label} — ${f.source}` })),
    ...need.filter((f) => fields[f.key]?.trim() && stillStale(f.key)).map((f) => ({ key: `${f.key}:stale`, label: `${f.label} — 원문이 바뀜 (다시 번역하거나 '번역 그대로 유지')` })),
    ...l.translationMissing[lang].filter((m) => m.key.startsWith("office.")).map((m) => ({ key: m.key, label: `${m.label} — ${m.source} (아래 중개사무소 번역)` })),
  ];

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
    const sendFields: Record<string, string> = {};
    for (const f of l.translatableFields) if (fields[f.key]?.trim()) sendFields[f.key] = fields[f.key]!.trim();
    setBusy(true);
    try {
      const next = await api<StaffListing>(`/api/listings/${l.id}/i18n/${lang}`, {
        method: "PUT",
        json: {
          title, desc, tags: tagList, fields: sendFields,
          ...(confirmed.length ? { confirmFields: confirmed.filter((k) => sendFields[k] !== undefined) } : {}),
          ...(canReview ? { reviewStatus: review } : {}),
        },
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
      {cur?.stale && (
        <p className="badges" style={{ margin: "0 0 8px" }}>
          <StaleBadge show />
          {cur.sourceChangedAt && <span className="fine">한국어 원문 변경 {new Date(cur.sourceChangedAt).toLocaleString("ko-KR")} · 확인 후 다시 저장하면 표시가 사라집니다.</span>}
        </p>
      )}
      {cur?.source === "machine" && cur.reviewStatus === "draft" && (
        <p className="badges" style={{ margin: "0 0 8px" }}>
          <MtDraftBadge row={cur} />
          <span className="fine">플랫폼이 한국어 원문으로 만든 자동 번역입니다. 통역원이 확인·수정한 뒤 &lsquo;공개&rsquo;로 저장해야 고객 화면에 나옵니다.</span>
        </p>
      )}
      {!canTranslate && <p className="fine">번역문은 플랫폼 운영자·통역원만 수정할 수 있습니다 (보기 전용).</p>}

      {cur?.machineSuggestion && (
        <MachineSuggestionBox
          lang={lang}
          s={cur.machineSuggestion}
          now={{ title, desc, tags, fields }}
          fieldLabels={Object.fromEntries(need.map((f) => [f.key, f.label]))}
          canApply={canTranslate}
          onApply={() => {
            const m = cur.machineSuggestion!;
            setTitle(m.title);
            setDesc(m.desc);
            setTags(m.tags.join(lang === "zh-CN" ? "，" : ", "));
            setFields((f) => ({ ...f, ...m.fields }));
            setOk("자동 번역을 입력란에 적용했습니다. 확인 후 저장하세요 (아직 저장되지 않았습니다).");
          }}
        />
      )}

      <div className="side">
        <div>
          <h3 style={{ marginTop: 0 }}>한국어 원문</h3>
          <div style={{ display: "grid", gap: 8 }}>
            <div><div className="fine">제목</div><div className="ro">{ko?.title || "(없음)"}</div></div>
            <div><div className="fine">소개문</div><div className="ro" style={{ minHeight: 120 }}>{ko?.desc || "(없음)"}</div></div>
            <div><div className="fine">태그</div><div className="ro">{ko?.tags.length ? ko.tags.join(", ") : "(없음)"}</div></div>
          </div>
        </div>
        <div style={{ display: "grid", gap: 8, alignContent: "start" }}>
          <h3 style={{ marginTop: 0 }}>{LANG_KO[lang]} 번역</h3>
          <label htmlFor={`tr-title-${lang}`}>제목<input id={`tr-title-${lang}`} lang={htmlLang} maxLength={100} value={title} disabled={dis} onChange={(e) => setTitle(e.target.value)} /></label>
          <label htmlFor={`tr-desc-${lang}`}>소개문<textarea id={`tr-desc-${lang}`} lang={htmlLang} rows={6} maxLength={3000} value={desc} disabled={dis} onChange={(e) => setDesc(e.target.value)} /></label>
          <label htmlFor={`tr-tags-${lang}`}>태그 (쉼표로 구분, 8개까지)<input id={`tr-tags-${lang}`} lang={htmlLang} value={tags} disabled={dis} onChange={(e) => setTags(e.target.value)} /></label>
        </div>
      </div>

      <h3>법정 표시 · 추가 항목 번역 <span className="lock">한국어 원문은 중개사 입력</span></h3>
      {need.length === 0 ? (
        <p className="fine">번역할 자유 입력 항목이 없습니다.</p>
      ) : (
        <div style={{ display: "grid", gap: 10 }}>
          {need.map((f) => {
            const id = `tr-f-${lang}-${f.key.replace(".", "-")}`;
            const empty = !fields[f.key]?.trim();
            const st = staleOf(f.key);
            const isStale = !empty && stillStale(f.key);
            const kept = !!st && confirmed.includes(f.key);
            return (
              <div key={f.key} className="side" style={{ gap: 8 }}>
                <div>
                  <div className="fine">{f.label} · 한국어 원문</div>
                  <div className="ro" lang="ko">{f.source}</div>
                  {st && !empty && (
                    <div className="missing" style={{ background: "var(--warn)", color: "var(--warnInk)", margin: "6px 0 0" }}>
                      <b>원문 변경: 이전 &lsquo;<span lang="ko">{st.translatedFrom}</span>&rsquo; → 현재 &lsquo;<span lang="ko">{st.source}</span>&rsquo;</b>
                      <div className="fine" style={{ color: "inherit" }}>
                        {kept ? "번역을 그대로 유지합니다 · 저장하면 확인으로 기록됩니다." : isStale ? "번역을 고치거나, 지금 번역이 맞으면 '번역 그대로 유지'를 누르세요." : "번역을 고쳤습니다 · 저장하면 현재 원문 기준 번역으로 기록됩니다."}
                      </div>
                      {canTranslate && (fields[f.key] ?? "") === (cur?.fields[f.key] ?? "") && (
                        <div className="acts-row" style={{ marginTop: 6 }}>
                          <button
                            className={`mini ${kept ? "pri" : ""}`}
                            aria-pressed={kept}
                            onClick={() => setConfirmed((c) => (c.includes(f.key) ? c.filter((x) => x !== f.key) : [...c, f.key]))}
                          >
                            {kept ? "유지 선택됨 (취소)" : "번역 그대로 유지(확인)"}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <label htmlFor={id} style={empty || isStale ? { color: "var(--errInk)" } : undefined}>
                  {f.label} · {LANG_KO[lang]}{empty ? " *미번역" : isStale ? " *원문 변경 · 확인 필요" : ""}
                  <input
                    id={id}
                    lang={htmlLang}
                    maxLength={300}
                    value={fields[f.key] ?? ""}
                    disabled={dis}
                    aria-invalid={empty || isStale || undefined}
                    onChange={(e) => setFields((s) => ({ ...s, [f.key]: e.target.value }))}
                  />
                </label>
              </div>
            );
          })}
        </div>
      )}
      {asIs.length > 0 && (
        <p className="fine">한글이 없어 그대로 표시하는 항목: {asIs.map((f) => `${f.label}(${f.source})`).join(", ")}</p>
      )}

      <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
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
        <MissingList items={missingNow} title="공개 전에 번역해야 할 항목" live={false} />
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

type OfficeKey = "name" | "addr" | "brokerName";
const OFFICE_KO: Record<OfficeKey, string> = { name: "중개사무소 명칭", addr: "사무소 소재지", brokerName: "개업공인중개사 성명" };
interface OfficeI18nView {
  officeId: string;
  lang: Lang;
  original: Record<OfficeKey, string>;
  needsTranslation: OfficeKey[];
  translation:
    | (Record<OfficeKey, string> & {
        source: string; reviewStatus: string; reviewedAt: string | null; stale: boolean; sourceChangedAt: string | null; updatedAt: string;
        machineSuggestion: (Record<OfficeKey, string> & { provider: string; createdAt: string }) | null;
      })
    | null;
}

/** 중개사무소 명칭·소재지·성명 번역 (사무소 단위, 모든 매물에 공통). Broker: read-only. */
function OfficeTranslation({ officeId, lang, canEdit, onSaved }: { officeId: string; lang: Lang; canEdit: boolean; onSaved: () => Promise<void> }) {
  const [v, setV] = useState<OfficeI18nView | null>(null);
  const [loadErr, setLoadErr] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    api<OfficeI18nView>(`/api/offices/${officeId}/i18n/${lang}`).then((d) => live && setV(d), (e) => live && setLoadErr(e));
    return () => {
      live = false;
    };
  }, [officeId, lang]);
  return (
    <div>
      <h3>중개사무소 번역 · {LANG_KO[lang]} <span className="lock">사무소 공통 · 모든 매물에 적용</span></h3>
      <ErrorBox error={loadErr} />
      {!v && !loadErr && <div className="fine" role="status">불러오는 중…</div>}
      {v && <OfficeForm key={v.translation?.updatedAt ?? "new"} v={v} lang={lang} canEdit={canEdit} onSaved={async (d) => { setV(d); await onSaved(); }} />}
    </div>
  );
}

function OfficeForm({ v, lang, canEdit, onSaved }: { v: OfficeI18nView; lang: Lang; canEdit: boolean; onSaved: (d: OfficeI18nView) => Promise<void> }) {
  const t = v.translation;
  const [ok, setOk] = useFlash(`office:${lang}`);
  const [vals, setVals] = useState<Record<OfficeKey, string>>({ name: t?.name ?? "", addr: t?.addr ?? "", brokerName: t?.brokerName ?? "" });
  const [review, setReview] = useState(t?.reviewStatus ?? "draft");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const htmlLang = lang === "zh-CN" ? "zh-CN" : "en";
  const missing = v.needsTranslation.filter((k) => !vals[k].trim()).map((k) => ({ key: `office.${k}`, label: `${OFFICE_KO[k]} — ${v.original[k]}` }));

  async function save() {
    setErr(null);
    setOk(null);
    setBusy(true);
    try {
      const d = await api<OfficeI18nView>(`/api/offices/${v.officeId}/i18n/${lang}`, { method: "PUT", json: { ...vals, reviewStatus: review } });
      setOk(`중개사무소 ${LANG_KO[lang]} 번역을 저장했습니다 · ${REVIEW_KO[d.translation?.reviewStatus ?? "draft"]}`);
      await onSaved(d);
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: 10 }}>
      <p className="badges" style={{ margin: 0 }}>
        <span className={`bd ${t?.reviewStatus === "published" ? "pub" : ""}`}>{t ? `${REVIEW_KO[t.reviewStatus]} · ${SOURCE_KO[t.source] ?? t.source}` : "번역 없음"}</span>
        <StaleBadge show={!!t?.stale} />
        <MtDraftBadge row={t} />
      </p>
      {t?.machineSuggestion && (
        <div className="sugg" role="region" aria-label={`중개사무소 ${LANG_KO[lang]} 새 자동 번역`}>
          <b>새 자동 번역 <span className="bd mt">{MT_DRAFT_KO}</span></b>
          <span className="fine">한국어 원문이 바뀌어 새로 만든 자동 번역입니다 ({new Date(t.machineSuggestion.createdAt).toLocaleString("ko-KR")}). 현재 번역은 그대로 유지됩니다.</span>
          {(Object.keys(OFFICE_KO) as OfficeKey[]).map((k) => (
            <div key={k} className="side" style={{ gap: 8 }}>
              <div><div className="fine">{OFFICE_KO[k]} · 현재 번역</div><div className="ro" lang={htmlLang}>{vals[k] || "(없음)"}</div></div>
              <div><div className="fine">{OFFICE_KO[k]} · 자동 번역</div><div className="ro" lang={htmlLang}>{t.machineSuggestion![k] || "(없음)"}</div></div>
            </div>
          ))}
          {canEdit && (
            <div className="acts-row">
              <button
                className="mini"
                onClick={() => {
                  const m = t.machineSuggestion!;
                  setVals({ name: m.name, addr: m.addr, brokerName: m.brokerName });
                  setOk("자동 번역을 입력란에 적용했습니다. 확인 후 저장하세요 (아직 저장되지 않았습니다).");
                }}
              >
                자동 번역 적용
              </button>
            </div>
          )}
        </div>
      )}
      {!canEdit && <p className="fine">사무소 번역은 플랫폼 운영자·통역원만 수정할 수 있습니다 (보기 전용).</p>}
      {(Object.keys(OFFICE_KO) as OfficeKey[]).map((k) => {
        const id = `tr-o-${lang}-${k}`;
        const needs = v.needsTranslation.includes(k);
        const empty = needs && !vals[k].trim();
        return (
          <div key={k} className="side" style={{ gap: 8 }}>
            <div>
              <div className="fine">{OFFICE_KO[k]} · 한국어 원문</div>
              <div className="ro" lang="ko">{v.original[k] || "(없음)"}</div>
            </div>
            <label htmlFor={id} style={empty ? { color: "var(--errInk)" } : undefined}>
              {OFFICE_KO[k]} · {LANG_KO[lang]}{empty ? " *미번역" : needs ? "" : " (한글 없음 · 그대로 표시)"}
              <input id={id} lang={htmlLang} maxLength={k === "addr" ? 200 : k === "name" ? 100 : 60} value={vals[k]} disabled={!canEdit} aria-invalid={empty || undefined} onChange={(e) => setVals((s) => ({ ...s, [k]: e.target.value }))} />
            </label>
          </div>
        );
      })}
      {canEdit && (
        <>
          <label htmlFor={`tr-o-review-${lang}`}>
            검수 상태
            <select id={`tr-o-review-${lang}`} value={review} onChange={(e) => setReview(e.target.value)}>
              <option value="draft">번역 초안 (고객 화면 비공개)</option>
              <option value="reviewed">검수 완료 (아직 비공개)</option>
              <option value="published">공개 (고객 화면에 표시)</option>
            </select>
          </label>
          <MissingList items={missing} title="공개 전에 번역해야 할 사무소 항목" live={false} />
          <div className="acts-row">
            <button className="mini pri" onClick={save} disabled={busy}>{busy ? "저장 중…" : `중개사무소 ${LANG_KO[lang]} 번역 저장`}</button>
            {ok && <span className="msg-ok" role="status">{ok}</span>}
          </div>
        </>
      )}
      <ErrorBox error={err} />
    </div>
  );
}

type Suggestion = NonNullable<NonNullable<StaffListing["i18n"]["zh-CN"]>["machineSuggestion"]>;

/** Machine translation kept aside (row is human / reviewed / published): current form values vs. the suggestion. */
function MachineSuggestionBox({
  lang, s, now, fieldLabels, canApply, onApply,
}: {
  lang: Lang;
  s: Suggestion;
  now: { title: string; desc: string; tags: string; fields: Record<string, string> };
  fieldLabels: Record<string, string>;
  canApply: boolean;
  onApply: () => void;
}) {
  const htmlLang = lang === "zh-CN" ? "zh-CN" : "en";
  const rows: [string, string, string][] = [
    ["제목", now.title, s.title],
    ["소개문", now.desc, s.desc],
    ["태그", now.tags, s.tags.join(lang === "zh-CN" ? "，" : ", ")],
    ...Object.entries(s.fields).map(([k, v]): [string, string, string] => [fieldLabels[k] ?? k, now.fields[k] ?? "", v]),
  ];
  return (
    <div className="sugg" role="region" aria-label={`${LANG_KO[lang]} 새 자동 번역`} style={{ marginBottom: 12 }}>
      <b>새 자동 번역 <span className="bd mt">{MT_DRAFT_KO}</span></b>
      <span className="fine">
        한국어 원문이 바뀌어 새로 만든 자동 번역입니다 ({new Date(s.createdAt).toLocaleString("ko-KR")}). 현재 번역은 그대로 유지되며, 적용해도 저장하기 전까지는 바뀌지 않습니다.
      </span>
      {rows.map(([label, cur, mt]) => (
        <div key={label} className="side" style={{ gap: 8 }}>
          <div><div className="fine">{label} · 현재 번역</div><div className="ro" lang={htmlLang}>{cur || "(없음)"}</div></div>
          <div><div className="fine">{label} · 자동 번역</div><div className="ro" lang={htmlLang}>{mt || "(없음)"}</div></div>
        </div>
      ))}
      {canApply && (
        <div className="acts-row">
          <button className="mini" onClick={onApply}>자동 번역 적용</button>
        </div>
      )}
    </div>
  );
}
