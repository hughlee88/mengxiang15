"use client";

import { useState, type FormEvent } from "react";
import { ErrorBox } from "./ErrorBox";
import { STORE_STATUS_KO } from "./labels";

export interface StoreFields {
  name: string;
  /** 고객 화면(중국어)의 매장 이름 — 비우면 한국어 이름 */
  nameZh: string;
  /** 고객 화면(영어)의 매장 이름 — 비우면 중국어 → 한국어 이름 */
  nameEn: string;
  addr: string;
  ownerName: string;
  phone: string;
  bankName: string;
  bankAccount: string;
  accountHolder: string;
  bizRegNo: string;
  industry: string;
  memo: string;
  status: "ACTIVE" | "SUSPENDED" | "CLOSED";
}

export const EMPTY_STORE: StoreFields = {
  name: "", nameZh: "", nameEn: "", addr: "", ownerName: "", phone: "", bankName: "", bankAccount: "", accountHolder: "", bizRegNo: "", industry: "", memo: "", status: "ACTIVE",
};

const TEXT: { key: Exclude<keyof StoreFields, "status" | "memo">; label: string; max: number; hint?: string; inputMode?: "numeric" | "tel" }[] = [
  { key: "name", label: "매장명 (한국어) *", max: 80 },
  { key: "nameZh", label: "중국어 이름", max: 80, hint: "고객 매장 선택 목록·QR 카드에 표시. 비우면 한국어 이름" },
  { key: "nameEn", label: "영어 이름", max: 80, hint: "영어 화면에 표시. 비우면 중국어 → 한국어 이름" },
  { key: "industry", label: "업종", max: 40, hint: "예: 편의점, 카페, 환전소" },
  { key: "addr", label: "주소", max: 200 },
  { key: "ownerName", label: "대표자", max: 60 },
  { key: "phone", label: "연락처", max: 30, inputMode: "tel" },
  { key: "bizRegNo", label: "사업자등록번호", max: 20, hint: "숫자와 - 만", inputMode: "numeric" },
  { key: "bankName", label: "정산 은행", max: 40 },
  { key: "bankAccount", label: "정산 계좌번호", max: 40, hint: "숫자와 - 만", inputMode: "numeric" },
  { key: "accountHolder", label: "예금주", max: 60 },
];

/** 매장 등록·수정 양식 (HANDOFF 2.3). Submits only changed fields when `initial` is given. */
export function StoreForm({
  initial, submitLabel, onSubmit, withReason,
}: {
  initial: StoreFields;
  submitLabel: string;
  onSubmit: (changed: Partial<StoreFields> & { reason?: string }) => Promise<void>;
  withReason?: boolean;
}) {
  const [v, setV] = useState<StoreFields>(initial);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const changed = (Object.keys(v) as (keyof StoreFields)[]).filter((k) => v[k] !== initial[k]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!v.name.trim()) {
      setErr(new Error("매장명을 입력하세요."));
      return;
    }
    setErr(null);
    setBusy(true);
    try {
      const body: Partial<StoreFields> & { reason?: string } = Object.fromEntries(changed.map((k) => [k, typeof v[k] === "string" ? v[k].trim() : v[k]]));
      if (withReason && reason.trim()) body.reason = reason.trim();
      await onSubmit(body);
      setReason("");
    } catch (e2) {
      setErr(e2);
    }
    setBusy(false);
  }

  return (
    <form className="f" onSubmit={submit} noValidate>
      <div className="grid2">
        {TEXT.map((f) => (
          <label key={f.key}>
            {f.label}
            <input
              value={v[f.key]} maxLength={f.max} inputMode={f.inputMode} required={f.key === "name"} lang={f.key === "nameZh" ? "zh-CN" : f.key === "nameEn" ? "en" : undefined}
              onChange={(e) => setV({ ...v, [f.key]: e.target.value })} aria-describedby={f.hint ? `sf-${f.key}` : undefined}
            />
            {f.hint && <span className="fine" id={`sf-${f.key}`}>{f.hint}</span>}
          </label>
        ))}
        <label>
          상태
          <select value={v.status} onChange={(e) => setV({ ...v, status: e.target.value as StoreFields["status"] })}>
            {Object.entries(STORE_STATUS_KO).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
          </select>
          <span className="fine">운영 중인 매장만 스캔이 기록되고 고객 선택 목록에 나옵니다.</span>
        </label>
      </div>
      <label>
        메모 (운영자용)
        <textarea rows={3} maxLength={2000} value={v.memo} onChange={(e) => setV({ ...v, memo: e.target.value })} />
      </label>
      {withReason && (
        <label>
          변경 사유 (선택, 감사 기록에 남음)
          <input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </label>
      )}
      <ErrorBox error={err} />
      <button className="mini pri" type="submit" disabled={busy || (!!withReason && changed.length === 0)} style={{ justifySelf: "start" }}>
        {busy ? "저장 중…" : submitLabel}
      </button>
    </form>
  );
}
