"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { fmtKst } from "./SettlementCommon";
import { BusinessInfoFooter } from "@/components/shared/BusinessInfoFooter";
import type { FooterBizLabels, PublicBusinessInfo } from "@/lib/business-info-view";

type PreviewLang = "zh-CN" | "ko" | "en";
export type FooterLabelsByLang = Record<PreviewLang, FooterBizLabels>;

interface Officer { name: string; title?: string; phone: string; email: string }
interface Stored {
  companyName: string; companyNameZh?: string; companyNameEn?: string; representative: string; bizRegNo: string; mailOrderRegNo?: string;
  address: string; addressZh?: string; addressEn?: string; customerPhone: string; customerEmail: string; customerWechat?: string;
  privacyOfficer: Officer; hostingProvider?: string;
}
interface AdminView { configured: boolean; value: Stored | null; effectiveFrom: string | null; changedBy: string | null; reason: string | null }

type TopKey = Exclude<keyof Stored, "privacyOfficer">;
type Draft = Record<TopKey, string> & { officer: Record<keyof Officer, string> };

const EMPTY: Draft = {
  companyName: "", companyNameZh: "", companyNameEn: "", representative: "", bizRegNo: "", mailOrderRegNo: "",
  address: "", addressZh: "", addressEn: "", customerPhone: "", customerEmail: "", customerWechat: "", hostingProvider: "",
  officer: { name: "", title: "", phone: "", email: "" },
};

/** form fields: label, helper text, required, placeholder (format example only — never real data) */
const FIELDS: { key: TopKey; label: string; help: string; req?: boolean; ph?: string; max: number; mode?: "tel" | "email" | "numeric" }[] = [
  { key: "companyName", label: "상호", help: "사업자등록증의 상호(법인명) 그대로 입력하세요.", req: true, max: 100 },
  { key: "companyNameZh", label: "상호 (중국어)", help: "중국어 화면에 대신 표시할 이름. 비우면 한국어 상호를 표시합니다.", max: 100 },
  { key: "companyNameEn", label: "상호 (영어)", help: "영어 화면에 대신 표시할 이름. 비우면 한국어 상호를 표시합니다.", max: 100 },
  { key: "representative", label: "대표자 성명", help: "사업자등록증의 대표자 성명", req: true, max: 60 },
  { key: "bizRegNo", label: "사업자등록번호", help: "사업자등록증의 등록번호 (###-##-##### 형식)", req: true, ph: "000-00-00000", max: 12, mode: "numeric" },
  { key: "mailOrderRegNo", label: "통신판매업 신고번호 (선택)", help: "통신판매업 신고를 했다면 신고번호 (예: 제0000-지역-0000호). 신고 전이면 비워 두세요.", max: 60 },
  { key: "address", label: "사업장 주소", help: "사업자등록증의 사업장 소재지", req: true, max: 200 },
  { key: "addressZh", label: "주소 (중국어)", help: "중국어 화면에 대신 표시할 주소. 비우면 한국어 주소를 표시합니다.", max: 200 },
  { key: "addressEn", label: "주소 (영어)", help: "영어 화면에 대신 표시할 주소. 비우면 한국어 주소를 표시합니다.", max: 200 },
  { key: "customerPhone", label: "고객센터 전화", help: "고객이 연락할 수 있는 전화번호 (숫자와 하이픈만)", req: true, ph: "000-0000-0000", max: 20, mode: "tel" },
  { key: "customerEmail", label: "고객센터 이메일", help: "고객 문의를 받을 이메일 주소", req: true, ph: "help@example.com", max: 120, mode: "email" },
  { key: "customerWechat", label: "고객센터 위챗 ID (선택)", help: "중국 고객용 위챗 ID. 비우면 표시하지 않습니다.", max: 40 },
  { key: "hostingProvider", label: "호스팅 서비스 제공자 (선택)", help: "서버를 빌린 회사 이름 (예: 네이버클라우드). 전자상거래법상 표시 항목입니다.", max: 100 },
];
const OFFICER_FIELDS: { key: keyof Officer; label: string; help: string; req?: boolean; ph?: string; max: number; mode?: "tel" | "email" }[] = [
  { key: "name", label: "개인정보 보호책임자 성명", help: "개인정보 처리 책임을 맡은 사람 (보통 대표자 또는 임원)", req: true, max: 60 },
  { key: "title", label: "직책 (선택)", help: "관리 화면에만 보관하고 고객 화면에는 표시하지 않습니다.", max: 60 },
  { key: "phone", label: "보호책임자 전화", help: "숫자와 하이픈만", req: true, ph: "000-0000-0000", max: 20, mode: "tel" },
  { key: "email", label: "보호책임자 이메일", help: "개인정보 열람·정정·삭제 요청을 받을 이메일", req: true, ph: "privacy@example.com", max: 120, mode: "email" },
];

function toDraft(v: Stored | null): Draft {
  if (!v) return EMPTY;
  const d = { ...EMPTY, officer: { ...EMPTY.officer } };
  for (const f of FIELDS) d[f.key] = v[f.key] ?? "";
  for (const f of OFFICER_FIELDS) d.officer[f.key] = v.privacyOfficer[f.key] ?? "";
  return d;
}

/** request value: trimmed; empty optional fields omitted (the server drops them too) */
function toValue(d: Draft) {
  const out: Record<string, unknown> = {};
  for (const f of FIELDS) if (d[f.key].trim() || f.req) out[f.key] = d[f.key].trim();
  const officer: Record<string, string> = {};
  for (const f of OFFICER_FIELDS) if (d.officer[f.key].trim() || f.req) officer[f.key] = d.officer[f.key].trim();
  out.privacyOfficer = officer;
  return out;
}

/** client-side copy of src/lib/business-info.ts publicBusinessInfo for the live preview (server stays authoritative) */
function previewInfo(d: Draft, lang: PreviewLang): PublicBusinessInfo | null {
  if (!d.companyName.trim()) return null;
  const pick = (ko: string, zh: string, en: string) => (lang === "zh-CN" ? zh.trim() || ko.trim() : lang === "en" ? en.trim() || ko.trim() : ko.trim());
  const opt = (s: string) => s.trim() || null;
  return {
    companyName: pick(d.companyName, d.companyNameZh, d.companyNameEn),
    representative: d.representative.trim(),
    bizRegNo: d.bizRegNo.trim(),
    mailOrderRegNo: opt(d.mailOrderRegNo),
    address: pick(d.address, d.addressZh, d.addressEn),
    customerPhone: d.customerPhone.trim(),
    customerEmail: d.customerEmail.trim(),
    customerWechat: opt(d.customerWechat),
    privacyOfficer: { name: d.officer.name.trim(), phone: d.officer.phone.trim(), email: d.officer.email.trim() },
    hostingProvider: opt(d.hostingProvider),
  };
}

const LANG_KO: Record<PreviewLang, string> = { "zh-CN": "중국어", ko: "한국어", en: "영어" };

/**
 * 설정 > 사업자 정보 (ADMIN): 전자상거래법 표시 사항 + 개인정보 보호책임자. Saving creates a new `business.info` version
 * (reason required, audited). Live preview of the customer footer in the three languages.
 */
export function BusinessInfoPanel({ labels }: { labels: FooterLabelsByLang }) {
  const [view, setView] = useState<AdminView | null>(null);
  const [d, setD] = useState<Draft>(EMPTY);
  const [reason, setReason] = useState("");
  const [lang, setLang] = useState<PreviewLang>("zh-CN");
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const v = await api<AdminView>("/api/admin/business-info");
      setView(v);
      setD(toDraft(v.value));
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
  }, [load]);

  const preview = useMemo(() => previewInfo(d, lang), [d, lang]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setOk(null);
    if (!reason.trim()) {
      setErr(new Error("변경 사유를 입력하세요."));
      return;
    }
    setBusy(true);
    try {
      const v = await api<AdminView>("/api/admin/business-info", { method: "PUT", json: { value: toValue(d), reason: reason.trim() } });
      setView(v);
      setD(toDraft(v.value));
      setReason("");
      setErr(null);
      setOk("사업자 정보를 저장했습니다. 고객 화면 하단에 바로 표시됩니다.");
    } catch (x) {
      setErr(x);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="asec" aria-labelledby="s-biz">
      <h2 id="s-biz">사업자 정보</h2>
      <p className="fine" style={{ marginTop: 0 }}>
        전자상거래법에 따라 고객 화면 하단에 상호·대표자·사업자등록번호·통신판매업 신고번호·주소·고객 연락처·호스팅 제공자를, 개인정보 보호법에 따라
        개인정보 보호책임자 연락처를 표시합니다. 입력하기 전에는 하단에 아무것도 표시하지 않고, 운영 준비 점검에서 &lsquo;사업자 정보 미입력&rsquo;으로 나옵니다.
        상호와 보호책임자는 문의서의 개인정보 동의문에도 들어갑니다.
      </p>
      {view && (
        <p className="fine">
          {view.configured ? <>현재 값: {view.effectiveFrom ? fmtKst(view.effectiveFrom) : "—"} 적용{view.reason ? ` · 사유: ${view.reason}` : ""}</> : <b>아직 입력하지 않았습니다.</b>}
        </p>
      )}
      <ErrorBox error={err} />
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      {!view && !err && <div className="empty" role="status">불러오는 중…</div>}
      {view && (
        <form className="f grid2" onSubmit={save} noValidate>
          {FIELDS.map((f) => (
            <label key={f.key}>
              {f.label}{f.req ? " *" : ""}
              <input
                value={d[f.key]} maxLength={f.max} placeholder={f.ph} inputMode={f.mode} type={f.mode === "email" ? "email" : "text"}
                required={f.req} onChange={(e) => setD({ ...d, [f.key]: e.target.value })}
              />
              <span className="fine">{f.help}</span>
            </label>
          ))}
          {OFFICER_FIELDS.map((f) => (
            <label key={`o-${f.key}`}>
              {f.label}{f.req ? " *" : ""}
              <input
                value={d.officer[f.key]} maxLength={f.max} placeholder={f.ph} inputMode={f.mode} type={f.mode === "email" ? "email" : "text"}
                required={f.req} onChange={(e) => setD({ ...d, officer: { ...d.officer, [f.key]: e.target.value } })}
              />
              <span className="fine">{f.help}</span>
            </label>
          ))}
          <label>
            변경 사유 *
            <input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="예: 통신판매업 신고번호 발급" />
            <span className="fine">저장할 때마다 새 버전으로 기록되고, 누가 언제 왜 바꿨는지 남습니다.</span>
          </label>
          <div className="acts-row">
            <button className="mini pri" type="submit" disabled={busy}>{busy ? "저장 중…" : "저장"}</button>
            <button className="mini" type="button" disabled={busy} onClick={() => { setD(toDraft(view.value)); setOk(null); setErr(null); }}>입력 되돌리기</button>
          </div>
        </form>
      )}
      <h3 style={{ fontSize: 16, marginTop: 18 }}>고객 화면 하단 미리보기</h3>
      <div className="rs-tabs" role="group" aria-label="미리보기 언어">
        {(Object.keys(LANG_KO) as PreviewLang[]).map((l) => (
          <button key={l} type="button" className="pill" aria-pressed={lang === l} onClick={() => setLang(l)}>{LANG_KO[l]}</button>
        ))}
      </div>
      <div className="foot" style={{ border: "1px dashed var(--line)", borderRadius: 8, padding: 12 }} lang={lang}>
        {preview ? <BusinessInfoFooter info={preview} labels={labels[lang]} /> : <span>상호를 입력하면 미리보기가 나타납니다. 입력 전에는 고객 화면에 아무것도 표시하지 않습니다.</span>}
      </div>
    </section>
  );
}
