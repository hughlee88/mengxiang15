"use client";

import { ApiErr } from "./api";
import { fieldLabel } from "./labels";

/**
 * Shows a server error in Korean. Server messages are already Korean; details are expanded:
 *  FORBIDDEN details.fields → field labels · LEGAL_INCOMPLETE details.missing → list · VALIDATION issues → per field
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
  } else if (error.code === "LEGAL_INCOMPLETE" && d && !Array.isArray(d) && Array.isArray(d.missing)) {
    return <MissingList items={d.missing as { key: string; label: string }[]} title="승인할 수 없습니다 · 미입력 법정 표시 항목" />;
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

export function MissingList({ items, title }: { items: { key: string; label: string }[]; title: string }) {
  if (!items.length) return null;
  return (
    <div className="missing" role="alert">
      <b>{title} ({items.length})</b>
      <ul>{items.map((m) => <li key={m.key}>{m.label}</li>)}</ul>
    </div>
  );
}
