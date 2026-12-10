"use client";

import { ApiErr } from "./api";
import { fieldLabel } from "./labels";

/**
 * Shows a server error in Korean. Server messages are already Korean; details are expanded:
 *  FORBIDDEN details.fields → field labels · LEGAL_INCOMPLETE / TRANSLATION_INCOMPLETE details.missing → list ·
 *  VALIDATION issues → per field · LEGAL_NOT_CONFIRMED / IMPORT_REVIEW_REQUIRED / SIBLING_MEDIA_UNCONFIRMED → what to do next
 */
export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  if (!(error instanceof ApiErr)) return <div className="missing" role="alert">{String((error as Error)?.message ?? error)}</div>;
  const d = error.details as Record<string, unknown> | unknown[] | undefined;
  let extra: React.ReactNode = null;
  if (error.code === "FORBIDDEN" && d && !Array.isArray(d) && Array.isArray(d.fields)) {
    extra = (
      <>
        <div>수정 권한이 없는 항목:</div>
        <ul>{(d.fields as string[]).map((f) => <li key={f}>{fieldLabel(f)}</li>)}</ul>
      </>
    );
  } else if (error.code === "FIELD_NOT_FOR_LAND" && d && !Array.isArray(d) && Array.isArray(d.fields)) {
    extra = (
      <>
        <div>토지 매물에 입력할 수 없는 건축물 항목:</div>
        <ul>{(d.fields as string[]).map((f) => <li key={f}>{fieldLabel(f)}</li>)}</ul>
      </>
    );
  } else if (error.code === "CONTENT_INCOMPLETE" && d && !Array.isArray(d) && Array.isArray(d.missing)) {
    return <MissingList items={d.missing as { key: string; label: string }[]} title="공개(승인)할 수 없습니다 · 미입력 항목" />;
  } else if (error.code === "LEGAL_INCOMPLETE" && d && !Array.isArray(d) && Array.isArray(d.missing)) {
    return <MissingList items={d.missing as { key: string; label: string }[]} title="승인할 수 없습니다 · 미입력 법정 표시 항목·필수 임대 조건" />;
  } else if (error.code === "TERMS_INCOMPLETE" && d && !Array.isArray(d) && Array.isArray(d.missing)) {
    return <MissingList items={d.missing as { key: string; label: string }[]} title="승인 요청할 수 없습니다 · 미입력 필수 임대 조건" />;
  } else if (error.code === "TRANSLATION_INCOMPLETE" && d && !Array.isArray(d) && Array.isArray(d.missing)) {
    const items = (d.missing as { key: string; label: string; source?: string }[]).map((m) => ({ key: m.key, label: m.source ? `${m.label} — ${m.source}` : m.label }));
    return <MissingList items={items} title="공개할 수 없습니다 · 번역되지 않은 항목" />;
  } else if (error.code === "LEGAL_NOT_CONFIRMED") {
    extra = <div>공인중개사가 매물 화면 위쪽의 &lsquo;법정 항목 확인 완료&rsquo;를 누르거나 법정 표시 항목을 확인해 저장해야 합니다.</div>;
  } else if (error.code === "IMPORT_REVIEW_REQUIRED") {
    extra = <div>플랫폼 운영자가 &lsquo;불러온 자료 검토&rsquo;에서 검토 완료를 눌러야 공개할 수 있습니다.</div>;
  } else if (error.code === "SIBLING_MEDIA_UNCONFIRMED") {
    extra = <div>사진·영상에서 &lsquo;다른 호실 자료 · 미공개&rsquo; 표시가 있는 항목을 확인(공개 허용)하거나 삭제한 뒤 다시 누르세요.</div>;
  } else if (error.code === "IMPORT_TARGET_NOT_DRAFT") {
    extra = <div>공개·승인 대기 중인 매물은 &lsquo;요청 회수&rsquo; 또는 &lsquo;공개 중단&rsquo;으로 작성 중 상태로 돌린 뒤 불러오세요.</div>;
  } else if (error.code === "VALIDATION" && Array.isArray(d)) {
    extra = (
      <ul>
        {(d as { path?: (string | number)[]; message?: string }[]).map((i, k) => (
          <li key={k}>{i.path?.length ? fieldLabel(i.path.join(".")) + ": " : ""}{i.message}</li>
        ))}
      </ul>
    );
  } else if (error.code === "VALIDATION" && d && !Array.isArray(d)) {
    extra = <pre style={{ whiteSpace: "pre-wrap", margin: 0 }}>{JSON.stringify(d)}</pre>;
  }
  return (
    <div className="missing" role="alert">
      <b>{error.message}</b>
      {extra}
    </div>
  );
}

/** `live=false` for a standing checklist that changes while typing (no alert announcements). */
export function MissingList({ items, title, live = true }: { items: { key: string; label: string }[]; title: string; live?: boolean }) {
  if (!items.length) return null;
  return (
    <div className="missing" role={live ? "alert" : undefined}>
      <b>{title} ({items.length})</b>
      <ul>{items.map((m) => <li key={m.key}>{m.label}</li>)}</ul>
    </div>
  );
}
