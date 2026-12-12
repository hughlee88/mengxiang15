"use client";

import { withEulReul } from "@/lib/josa";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { confirmDeactivation } from "./partner-confirm";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { ROLE_KO } from "./labels";
import { RsTabs, fmtKst } from "./SettlementCommon";
import { useMe } from "./StaffShell";

// ───────────────────────────── API shapes ─────────────────────────────

type VatType = "GENERAL" | "SIMPLIFIED";
interface Office { id: string; name: string; addr: string; tel: string; regNo: string; brokerName: string; bizRegNo: string | null; vatType: VatType | null; active: boolean; updatedAt: string }
interface UserRow {
  id: string; role: string; email: string | null; name: string | null; phone: string | null; status: "ACTIVE" | "DISABLED";
  officeId: string | null; storeId: string | null; agencyId: string | null; partnerId: string | null;
  lockedUntil: string | null; lastLoginAt: string | null; createdAt: string;
  /** suspended by the 거래 중단 of the office / agency — restored when it is re-activated */
  partnerSuspended?: boolean;
  /** the ADMIN-set password has not been changed by the person yet */
  mustChangePassword?: boolean;
  /** computed when the list is loaded (login lock still running) */
  locked?: boolean;
}
interface Limits { maxOffices: number; maxBrokersPerOffice: number; maxInterpreters: number; activeOffices: number; activeInterpreters: number; activeBrokersByOffice: Record<string, number> }
interface Opt { id: string; label: string }

/** roles managed here (customers self-register) */
const ROLES = ["BROKER", "INTERPRETER", "STORE", "SELLER", "AGENCY", "ADVERTISER", "ADMIN"] as const;
type StaffRole = (typeof ROLES)[number];
const LINK_OF: Partial<Record<StaffRole, { field: "officeId" | "storeId" | "agencyId" | "partnerId"; label: string }>> = {
  BROKER: { field: "officeId", label: "중개사무소" },
  STORE: { field: "storeId", label: "QR 매장" },
  AGENCY: { field: "agencyId", label: "여행사" },
  ADVERTISER: { field: "partnerId", label: "제휴 상점" },
};
const USER_STATUS_KO: Record<string, string> = { ACTIVE: "사용 중", DISABLED: "사용 중지" };
const PW_RULES = "비밀번호 규칙: 10자 이상, 영문과 숫자를 함께 (이메일 아이디는 넣을 수 없음).";
/** create / reset of another person's password → they must change it at the next login (server: mustChangePassword) */
const PW_HELP = `${PW_RULES} 정한 비밀번호는 본인에게 직접 전달하세요. 본인은 처음 로그인할 때 이 비밀번호를 새 비밀번호로 바꿔야 합니다.`;

async function allPages<T>(base: string, take: number): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 20; i++) {
    const sep = base.includes("?") ? "&" : "?";
    const d: { items: T[]; nextCursor?: string | null } = await api(`${base}${sep}take=${take}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    out.push(...d.items);
    cursor = d.nextCursor ?? null;
    if (!cursor) break;
  }
  return out;
}

/** /admin/accounts — ADMIN: 중개사무소 (법정 5항목 + 운영 상태) · 직원 계정 (역할별 목록·만들기·수정·비밀번호 재설정·잠금 해제) */
export function AccountsAdmin() {
  const [tab, setTab] = useState<"offices" | "users">("offices");
  // links from other screens (e.g. 상품공급자·판매자 → '판매자 계정 만들기'): ?tab=users&role=SELLER&new=1 opens the
  // staff tab on that role with the create form open. Read on every show (hidden pages re-run effects when shown again).
  const [preset, setPreset] = useState<{ role: StaffRole; create: boolean; n: number } | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const r = q.get("role");
    const h = setTimeout(() => {
      if (q.get("tab") === "users" || r) setTab("users");
      if (r && (ROLES as readonly string[]).includes(r)) setPreset((p) => ({ role: r as StaffRole, create: q.get("new") === "1", n: (p?.n ?? 0) + 1 }));
    }, 0);
    return () => clearTimeout(h);
  }, []);
  const [offices, setOffices] = useState<Office[] | null>(null);
  const [limits, setLimits] = useState<Limits | null>(null);
  const [err, setErr] = useState<unknown>(null);

  const loadOffices = useCallback(async () => {
    try {
      const [o, l] = [await api<{ items: Office[] }>("/api/offices"), await api<Limits>("/api/admin/account-limits")];
      setOffices(o.items);
      setLimits(l);
      setErr(null);
    } catch (e) {
      setErr(e);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    loadOffices();
  }, [loadOffices]);

  return (
    <>
      <h1 style={{ fontSize: 20, margin: "0 0 10px" }}>사무소·직원 계정</h1>
      {limits && (
        <p className="badges" style={{ margin: "0 0 10px" }}>
          <span className={`bd ${limits.activeOffices >= limits.maxOffices ? "pending" : ""}`}>중개사무소 운영 중 {limits.activeOffices} / 최대 {limits.maxOffices}곳</span>
          <span className="bd">사무소당 중개사 최대 {limits.maxBrokersPerOffice}명</span>
          <span className={`bd ${limits.activeInterpreters >= limits.maxInterpreters ? "pending" : ""}`}>통역원 {limits.activeInterpreters} / 최대 {limits.maxInterpreters}명</span>
        </p>
      )}
      <ErrorBox error={err} />
      <RsTabs label="계정 종류" value={tab} onChange={setTab} tabs={[["offices", "중개사무소"], ["users", "직원 계정"]]} />
      {tab === "offices" && <OfficesPanel offices={offices} limits={limits} reload={loadOffices} />}
      {tab === "users" && <UsersPanel key={preset ? `${preset.role}-${preset.n}` : "users"} offices={offices ?? []} reloadLimits={loadOffices} initialRole={preset?.role} initialCreate={preset?.create} />}
    </>
  );
}

// ───────────────────────────── 중개사무소 ─────────────────────────────

const OFFICE_FIELDS: { key: "name" | "addr" | "tel" | "regNo" | "brokerName"; label: string; max: number; help?: string }[] = [
  { key: "name", label: "명칭", max: 100 },
  { key: "addr", label: "소재지", max: 200 },
  { key: "tel", label: "연락처", max: 40 },
  {
    key: "regNo",
    label: "중개사무소 등록번호 (개설등록번호, 등록증의 '제○○○○○-○○○○-○○○○○호')",
    max: 60,
    help: "중개사무소등록증의 등록번호 (예: 가-0000-0000 또는 제00000-0000-00000호). 사업자등록번호가 아닙니다. 적힌 그대로 입력하면 고객 매물 화면에 그대로 표시됩니다.",
  },
  { key: "brokerName", label: "개업공인중개사 성명", max: 40 },
];
const VAT_KO: Record<VatType, string> = { GENERAL: "일반과세자", SIMPLIFIED: "간이과세자" };
type OfficeDraft = Record<(typeof OFFICE_FIELDS)[number]["key"], string> & { active: boolean; bizRegNo: string; vatType: VatType | "" };
const EMPTY_OFFICE: OfficeDraft = { name: "", addr: "", tel: "", regNo: "", brokerName: "", active: true, bizRegNo: "", vatType: "" };
const draftOf = (o: Office): OfficeDraft => ({ name: o.name, addr: o.addr, tel: o.tel, regNo: o.regNo, brokerName: o.brokerName, active: o.active, bizRegNo: o.bizRegNo ?? "", vatType: o.vatType ?? "" });
/** request body: empty 사업자등록번호 / 과세 유형 → null */
const officeBody = (d: OfficeDraft) => ({ ...d, bizRegNo: d.bizRegNo.trim() || null, vatType: d.vatType || null });

function OfficesPanel({ offices, limits, reload }: { offices: Office[] | null; limits: Limits | null; reload: () => Promise<void> }) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const cur = offices?.find((o) => o.id === editing);

  return (
    <section className="asec" aria-labelledby="s-offices">
      <div className="row" style={{ marginBottom: 8 }}>
        <h2 id="s-offices" style={{ margin: 0 }}>중개사무소</h2>
        <button className="mini acc" aria-expanded={editing === "new"} onClick={() => { setOk(null); setEditing(editing === "new" ? null : "new"); }}>
          {editing === "new" ? "등록 닫기" : "＋ 새 사무소 등록"}
        </button>
      </div>
      <p className="fine" style={{ marginTop: 0 }}>법정 표시 5항목(명칭·소재지·연락처·중개사무소 등록번호·개업공인중개사 성명)은 모든 매물 화면에 그대로 표시됩니다. 비어 있는 항목이 있으면 그 사무소 매물은 승인할 수 없습니다. 사업자등록번호·과세 유형은 직원 화면에만 보입니다.</p>
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      {editing === "new" && (
        <OfficeForm
          initial={EMPTY_OFFICE}
          submitLabel="사무소 등록"
          onSubmit={async (b) => {
            await api("/api/offices", { method: "POST", json: officeBody(b) });
            setEditing(null);
            setOk(`'${b.name}' 사무소를 등록했습니다.`);
            await reload();
          }}
          onCancel={() => setEditing(null)}
        />
      )}
      {offices === null ? (
        <div className="empty" role="status">불러오는 중…</div>
      ) : offices.length === 0 ? (
        <div className="empty">등록된 중개사무소가 없습니다.</div>
      ) : (
        <div className="tblwrap">
          <table className="tbl">
            <caption className="sr-only">중개사무소 목록</caption>
            <thead>
              <tr>
                <th scope="col">명칭</th><th scope="col">소재지 · 연락처</th><th scope="col">중개사무소 등록번호 · 대표</th><th scope="col">상태</th><th scope="col">중개사</th><th scope="col">수정</th>
              </tr>
            </thead>
            <tbody>
              {offices.map((o) => (
                <tr key={o.id}>
                  <td><b>{o.name || "(명칭 없음)"}</b></td>
                  <td>{o.addr || "—"}<div className="fine">{o.tel || "연락처 없음"}</div></td>
                  <td>
                    {o.regNo || "—"}
                    <div className="fine">{o.brokerName || "대표 미입력"}</div>
                    {(o.bizRegNo || o.vatType) && <div className="fine">사업자 {o.bizRegNo || "—"}{o.vatType ? ` · ${VAT_KO[o.vatType]}` : ""}</div>}
                  </td>
                  <td><span className={`bd ${o.active ? "approved" : ""}`}>{o.active ? "운영 중" : "운영 중지"}</span></td>
                  <td className="money">{limits ? `${limits.activeBrokersByOffice[o.id] ?? 0} / ${limits.maxBrokersPerOffice}명` : "—"}</td>
                  <td><button className="mini" aria-expanded={editing === o.id} onClick={() => { setOk(null); setEditing(editing === o.id ? null : o.id); }}>{editing === o.id ? "닫기" : "수정"}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {cur && (
        <div style={{ marginTop: 12 }}>
          <h3 style={{ fontSize: 16 }}>{cur.name || "(명칭 없음)"} 수정</h3>
          <OfficeForm
            initial={draftOf(cur)}
            submitLabel="저장"
            onSubmit={async (b) => {
              if (cur.active && !b.active && !(await confirmDeactivation("office", cur.id, cur.name || "(명칭 없음)"))) return;
              const r = await api<{ accountChange?: { suspended: number; restored: number; notRestored: number } }>(`/api/offices/${cur.id}`, { method: "PATCH", json: officeBody(b) });
              setEditing(null);
              const c = r.accountChange;
              setOk(
                c && !b.active ? `'${b.name}' 사무소를 운영 중지했습니다. 중개사 계정 ${c.suspended}개를 사용 중지했고, 매물은 고객 화면에서 숨겨집니다.`
                  : c && b.active ? `'${b.name}' 사무소를 다시 운영합니다. 운영 중지 때 멈춘 계정 ${c.restored}개를 다시 사용할 수 있습니다.${c.notRestored ? ` 계정 수 한도 때문에 ${c.notRestored}개는 사용 중지 상태로 남았습니다.` : ""}`
                    : `'${b.name}' 사무소 정보를 저장했습니다.`,
              );
              await reload();
            }}
            onCancel={() => setEditing(null)}
          />
        </div>
      )}
    </section>
  );
}

function OfficeForm({ initial, submitLabel, onSubmit, onCancel }: { initial: OfficeDraft; submitLabel: string; onSubmit: (b: OfficeDraft) => Promise<void>; onCancel: () => void }) {
  const [d, setD] = useState<OfficeDraft>(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await onSubmit({ ...d, ...Object.fromEntries(OFFICE_FIELDS.map((f) => [f.key, d[f.key].trim()])) });
    } catch (x) {
      setErr(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="f grid2" onSubmit={submit} style={{ marginBottom: 12 }}>
      {OFFICE_FIELDS.map((f) => (
        <label key={f.key}>
          {f.label}
          <input value={d[f.key]} maxLength={f.max} onChange={(e) => setD({ ...d, [f.key]: e.target.value })} />
          {f.help && <span className="fine">{f.help}</span>}
        </label>
      ))}
      <label>
        사업자등록번호 (선택)
        <input value={d.bizRegNo} maxLength={12} inputMode="numeric" placeholder="123-45-67890" onChange={(e) => setD({ ...d, bizRegNo: e.target.value })} />
        <span className="fine">사업자등록증의 등록번호(###-##-#####). 직원 화면에만 보이고 고객 화면에는 표시하지 않습니다.</span>
      </label>
      <label>
        과세 유형 (선택)
        <select value={d.vatType} onChange={(e) => setD({ ...d, vatType: e.target.value as VatType | "" })}>
          <option value="">미입력</option>
          <option value="GENERAL">{VAT_KO.GENERAL}</option>
          <option value="SIMPLIFIED">{VAT_KO.SIMPLIFIED}</option>
        </select>
        <span className="fine">계약 내용 입력 때 &lsquo;중개보수 부가세 별도 수령&rsquo;의 처음 값으로 씁니다. 일반과세자는 받음, 간이과세자는 받지 않음 (건마다 바꿀 수 있음).</span>
      </label>
      <label>
        상태
        <select value={d.active ? "1" : "0"} onChange={(e) => setD({ ...d, active: e.target.value === "1" })}>
          <option value="1">운영 중</option>
          <option value="0">운영 중지</option>
        </select>
        <span className="fine">운영 중지하면 이 사무소의 중개사 계정이 바로 사용 중지되고 매물이 고객 화면에서 숨겨집니다. 다시 &lsquo;운영 중&rsquo;으로 바꾸면 그때 중지된 계정과 매물이 돌아옵니다.</span>
      </label>
      <ErrorBox error={err} />
      <div className="acts-row">
        <button className="mini pri" type="submit" disabled={busy}>{busy ? "저장 중…" : submitLabel}</button>
        <button className="mini" type="button" onClick={onCancel}>취소</button>
      </div>
    </form>
  );
}

// ───────────────────────────── 직원 계정 ─────────────────────────────

function UsersPanel({ offices, reloadLimits, initialRole, initialCreate }: { offices: Office[]; reloadLimits: () => Promise<void>; initialRole?: StaffRole; initialCreate?: boolean }) {
  const me = useMe();
  const [role, setRole] = useState<StaffRole>(initialRole ?? "BROKER");
  const [rows, setRows] = useState<UserRow[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [creating, setCreating] = useState(!!initialCreate);
  const [editing, setEditing] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [links, setLinks] = useState<{ stores: Opt[]; agencies: Opt[]; partners: Opt[] } | null>(null);

  const load = useCallback(async () => {
    try {
      const items = await allPages<UserRow>(`/api/admin/users?role=${role}`, 200);
      const now = Date.now();
      setRows(items.map((u) => ({ ...u, locked: !!u.lockedUntil && new Date(u.lockedUntil).getTime() > now })));
      setErr(null);
    } catch (e) {
      setErr(e);
      setRows([]);
    }
  }, [role]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch for the selected role
    load();
  }, [load]);

  // link targets (store / agency / partner names) — loaded once; shown instead of internal ids
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const stores = await allPages<{ id: string; code: string; name: string }>("/api/admin/stores", 200);
        const agencies = (await api<{ items: { id: string; name: string }[] }>("/api/admin/agencies")).items;
        const partners = await allPages<{ id: string; titleKo: string | null; titleZh: string | null }>("/api/content/partners", 100);
        if (alive)
          setLinks({
            stores: stores.map((s) => ({ id: s.id, label: `${s.code} ${s.name}` })),
            agencies: agencies.map((a) => ({ id: a.id, label: a.name })),
            partners: partners.map((p) => ({ id: p.id, label: p.titleKo || p.titleZh || "(이름 없음)" })),
          });
      } catch (e) {
        if (alive) setErr(e);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const officeOpts = useMemo<Opt[]>(() => offices.map((o) => ({ id: o.id, label: `${o.name || "(명칭 없음)"}${o.active ? "" : " (운영 중지)"}` })), [offices]);
  const optsFor = (r: StaffRole): Opt[] => {
    const l = LINK_OF[r]?.field;
    if (l === "officeId") return officeOpts;
    if (l === "storeId") return links?.stores ?? [];
    if (l === "agencyId") return links?.agencies ?? [];
    if (l === "partnerId") return links?.partners ?? [];
    return [];
  };
  const linkLabel = (u: UserRow) => {
    const l = LINK_OF[u.role as StaffRole];
    if (!l) return "—";
    const id = u[l.field];
    if (!id) return "—";
    return optsFor(u.role as StaffRole).find((o) => o.id === id)?.label ?? "(불러오는 중)";
  };
  const afterChange = async (msg: string) => {
    setOk(msg);
    await load();
    await reloadLimits();
  };

  return (
    <section className="asec" aria-labelledby="s-users">
      <div className="row" style={{ marginBottom: 8 }}>
        <h2 id="s-users" style={{ margin: 0 }}>직원 계정</h2>
        <button className="mini acc" aria-expanded={creating} onClick={() => { setOk(null); setCreating((v) => !v); }}>{creating ? "만들기 닫기" : "＋ 새 계정 만들기"}</button>
      </div>
      <RsTabs label="역할" value={role} onChange={(r) => { setRole(r); setEditing(null); setOk(null); }} tabs={ROLES.map((r) => [r, ROLE_KO[r] ?? r] as [StaffRole, string])} />
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      {creating && (
        <CreateUserForm
          defaultRole={role}
          optsFor={optsFor}
          onCreated={async (u) => {
            setCreating(false);
            setRole(u.role as StaffRole);
            await afterChange(`${ROLE_KO[u.role] ?? u.role} 계정 ${withEulReul(u.email ?? u.name ?? "")} 만들었습니다. 비밀번호는 본인에게 직접 전달하세요. 처음 로그인할 때 새 비밀번호로 바꾸게 됩니다.`);
          }}
        />
      )}
      <ErrorBox error={err} />
      {rows === null ? (
        <div className="empty" role="status">불러오는 중…</div>
      ) : rows.length === 0 ? (
        <div className="empty">{ROLE_KO[role]} 계정이 없습니다.</div>
      ) : (
        <div className="tblwrap">
          <table className="tbl">
            <caption className="sr-only">{ROLE_KO[role]} 계정 목록</caption>
            <thead>
              <tr>
                <th scope="col">이름 · 이메일</th><th scope="col">휴대폰</th>{LINK_OF[role] && <th scope="col">{LINK_OF[role]!.label}</th>}
                <th scope="col">상태</th><th scope="col">마지막 로그인</th><th scope="col">관리</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => {
                const locked = !!u.locked;
                return (
                  <tr key={u.id}>
                    <td><b>{u.name || "(이름 없음)"}</b><div className="fine">{u.email}</div></td>
                    <td>{u.phone || "—"}</td>
                    {LINK_OF[role] && <td>{linkLabel(u)}</td>}
                    <td>
                      <span className={`bd ${u.status === "ACTIVE" ? "approved" : ""}`}>{USER_STATUS_KO[u.status] ?? u.status}</span>
                      {u.partnerSuspended && <span className="bd pending" title="사무소·여행사가 운영(거래) 중지되어 함께 사용 중지된 계정입니다. 다시 운영하면 자동으로 다시 사용할 수 있습니다.">운영 중지로 함께 중지</span>}
                      {locked && <span className="bd miss">잠김 (~{fmtKst(u.lockedUntil)})</span>}
                      {u.mustChangePassword && <span className="bd pending">비밀번호 변경 전</span>}
                    </td>
                    <td>{fmtKst(u.lastLoginAt)}</td>
                    <td>
                      <button className="mini" aria-expanded={editing === u.id} onClick={() => { setOk(null); setEditing(editing === u.id ? null : u.id); }}>{editing === u.id ? "닫기" : "관리"}</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {editing && rows?.find((u) => u.id === editing) && (
        <EditUser key={editing} u={rows.find((u) => u.id === editing)!} self={me.id === editing} onDone={async (msg) => { setEditing(null); await afterChange(msg); }} />
      )}
    </section>
  );
}

function CreateUserForm({ defaultRole, optsFor, onCreated }: { defaultRole: StaffRole; optsFor: (r: StaffRole) => Opt[]; onCreated: (u: UserRow) => Promise<void> }) {
  const [role, setRole] = useState<StaffRole>(defaultRole);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const l = LINK_OF[role];
  const opts = optsFor(role);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const body: Record<string, unknown> = { role, email: email.trim(), name: name.trim(), password, phone: phone.trim() || null };
      if (l) body[l.field] = link || null;
      const u = await api<UserRow>("/api/admin/users", { method: "POST", json: body });
      await onCreated(u);
    } catch (x) {
      setErr(x);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="f grid2" onSubmit={submit} style={{ margin: "10px 0 14px" }} aria-label="새 계정 만들기">
      <label>
        역할
        <select value={role} onChange={(e) => { setRole(e.target.value as StaffRole); setLink(""); }}>
          {ROLES.map((r) => <option key={r} value={r}>{ROLE_KO[r] ?? r}</option>)}
        </select>
      </label>
      {l && (
        <label>
          {l.label} (필수)
          <select value={link} onChange={(e) => setLink(e.target.value)} required>
            <option value="">선택하세요</option>
            {opts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
          {opts.length === 0 && <span className="fine">먼저 {withEulReul(l.label)} 등록하세요.</span>}
        </label>
      )}
      <label>이메일 (로그인 아이디)<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={200} autoComplete="off" /></label>
      <label>이름<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} /></label>
      <label>휴대폰 (알림톡 받을 번호, 선택)<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} placeholder="010-0000-0000" /></label>
      <label>처음 비밀번호<input type="text" value={password} onChange={(e) => setPassword(e.target.value)} required maxLength={200} autoComplete="new-password" /></label>
      <p className="fine" style={{ margin: 0 }}>{PW_HELP}</p>
      {role === "ADMIN" && <p className="fine" style={{ margin: 0 }}>플랫폼 운영자 계정은 모든 정보(개인정보·정산 포함)를 볼 수 있습니다.</p>}
      <ErrorBox error={err} />
      <div className="acts-row"><button className="mini pri" type="submit" disabled={busy}>{busy ? "만드는 중…" : "계정 만들기"}</button></div>
    </form>
  );
}

function EditUser({ u, self, onDone }: { u: UserRow; self: boolean; onDone: (msg: string) => Promise<void> }) {
  const [name, setName] = useState(u.name ?? "");
  const [phone, setPhone] = useState(u.phone ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const locked = !!u.locked;

  async function patch(body: Record<string, unknown>, msg: string) {
    setBusy(true);
    setErr(null);
    try {
      await api(`/api/admin/users/${u.id}`, { method: "PATCH", json: body });
      await onDone(msg);
    } catch (x) {
      setErr(x);
    } finally {
      setBusy(false);
    }
  }
  const who = u.name || u.email || "계정";
  return (
    <div className="asec" style={{ marginTop: 12 }} aria-label={`${who} 관리`}>
      <h3 style={{ fontSize: 16, marginTop: 0 }}>{who} 관리</h3>
      <form className="f grid2" onSubmit={(e) => { e.preventDefault(); patch({ name: name.trim(), phone: phone.trim() || null }, `${who}: 이름·휴대폰을 저장했습니다.`); }}>
        <label>이름<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} /></label>
        <label>휴대폰 (선택)<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} /></label>
        <div className="acts-row"><button className="mini pri" type="submit" disabled={busy}>이름·휴대폰 저장</button></div>
      </form>
      <form className="f grid2" style={{ marginTop: 10 }} onSubmit={(e) => { e.preventDefault(); if (window.confirm(`${who}의 비밀번호를 바꿀까요? 로그인 중인 기기는 모두 로그아웃됩니다.`)) patch({ password }, self ? `${who}: 비밀번호를 바꿨습니다. 다시 로그인하세요.` : `${who}: 비밀번호를 바꿨습니다. 새 비밀번호를 본인에게 직접 전달하세요. 다음 로그인 때 새 비밀번호로 바꾸게 됩니다.`); }}>
        <label>새 비밀번호<input type="text" value={password} onChange={(e) => setPassword(e.target.value)} required maxLength={200} autoComplete="new-password" /></label>
        <p className="fine" style={{ margin: 0 }}>{self ? `${PW_RULES} 내 비밀번호는 위 메뉴의 ‘비밀번호 변경’에서 바꾸는 것이 편합니다.` : PW_HELP}</p>
        <div className="acts-row"><button className="mini" type="submit" disabled={busy || !password}>비밀번호 재설정</button></div>
      </form>
      <div className="acts-row" style={{ marginTop: 10 }}>
        {locked && <button className="mini" disabled={busy} onClick={() => patch({ unlock: true }, `${who}: 로그인 잠금을 풀었습니다.`)}>잠금 해제</button>}
        {u.status === "ACTIVE" ? (
          <button className="mini" disabled={busy || self} title={self ? "자기 계정은 사용 중지할 수 없습니다." : undefined} onClick={() => { if (window.confirm(`${who} 계정을 사용 중지할까요? 바로 로그아웃되고 로그인할 수 없습니다.`)) patch({ status: "DISABLED" }, `${who}: 사용 중지했습니다.`); }}>사용 중지</button>
        ) : (
          <button className="mini pri" disabled={busy} onClick={() => patch({ status: "ACTIVE" }, `${who}: 다시 사용할 수 있게 했습니다.`)}>다시 사용</button>
        )}
      </div>
      <ErrorBox error={err} />
    </div>
  );
}
