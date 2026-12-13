"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { SLUG_OF, type ContentType } from "@/lib/content-fields";
import { confirmDeactivation } from "./partner-confirm";
import { api } from "./api";
import { ErrorBox } from "./ErrorBox";
import { CONTENT_ENUM_KO, fmtDateTime } from "./labels";
import { contentHome, useMe } from "./StaffShell";

/** /admin/content → first content page of the role */
export function ContentHomeRedirect() {
  const me = useMe();
  useEffect(() => {
    window.location.replace(contentHome(me.role));
  }, [me.role]);
  return <div className="empty" role="status">이동 중…</div>;
}

/* ───────────────────────────── 승인 대기 ───────────────────────────── */

interface QueueItem {
  type: ContentType | "LISTING";
  id: string;
  ref: string | null;
  titleKo: string | null;
  status: string;
  submittedAt: string | null;
  owner: { kind: string; id: string | null; name: string | null };
  missingCount: number;
  /** LISTING: imported data awaits the ADMIN import review (approve blocked until completed) */
  needsImportReview?: boolean;
  /** the zh-CN translation is published and up to date (customers read zh-CN) */
  zhPublished: boolean;
}
const OWNER_KO: Record<string, string> = { SELLER: "판매자", PLATFORM: "플랫폼", PARTNER: "제휴 상점", AGENCY: "여행사", OFFICE: "중개사무소" };
const hrefOf = (i: QueueItem) => (i.type === "LISTING" ? `/admin/listings/${i.id}` : `/admin/content/${SLUG_OF[i.type]}/${i.id}`);

/** 승인 대기 (ADMIN): pending listings + content of every type, oldest request first. */
export function ApprovalQueue() {
  const [items, setItems] = useState<QueueItem[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [type, setType] = useState("");
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const d = await api<{ items: QueueItem[]; counts: Record<string, number> }>("/api/admin/content/pending");
      setItems(d.items);
      setCounts(d.counts);
    } catch (e) {
      setErr(e);
      setItems([]);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
  }, [load]);

  async function approve(i: QueueItem) {
    if (i.type === "LISTING") return;
    setErr(null);
    setOk(null);
    setBusy(i.id);
    try {
      await api(`/api/content/${SLUG_OF[i.type]}/${i.id}/transition`, { method: "POST", json: { action: "approve" } });
      setOk(
        i.zhPublished
          ? `'${i.titleKo || i.id}'을(를) 승인했습니다. 고객 화면에 공개됩니다.`
          : `'${i.titleKo || i.id}'을(를) 승인했습니다. 중국어 번역 검수가 끝나면 고객 화면에 공개됩니다.`,
      );
      await load();
    } catch (e) {
      setErr(e);
    }
    setBusy(null);
  }

  const shown = (items ?? []).filter((i) => (type === "ZH_TODO" ? !i.zhPublished : !type || i.type === type));
  const zhTodo = (items ?? []).filter((i) => !i.zhPublished).length;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return (
    <>
      <h1 style={{ fontSize: 20, margin: "0 0 12px" }}>승인 대기 {items ? `(${total})` : ""}</h1>
      <div className="chips2" role="group" aria-label="종류">
        <button className="pill" aria-pressed={type === ""} onClick={() => setType("")}>전체 {total}</button>
        {(["LISTING", "SHOP_ITEM", "TOUR", "TRAVEL_PRODUCT", "PARTNER"] as const).map((t) => (
          <button key={t} className="pill" aria-pressed={type === t} onClick={() => setType(t)}>{CONTENT_ENUM_KO[t]} {counts[t] ?? 0}</button>
        ))}
        <button className="pill" aria-pressed={type === "ZH_TODO"} onClick={() => setType("ZH_TODO")}>번역 검수 대기 {zhTodo}</button>
      </div>
      {type === "ZH_TODO" && (
        <p className="fine">중국어 번역이 아직 검수(공개)되지 않은 항목입니다. 승인해도 통역원이 번역을 검수해야 고객 화면에 보입니다. 공개 중인 매물까지 모두 보려면 매물 관리에서 &lsquo;중국어 번역: 번역 검수 대기&rsquo;를 고르세요.</p>
      )}
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      <ErrorBox error={err} />
      {items === null ? (
        <div className="empty" role="status">불러오는 중…</div>
      ) : shown.length === 0 ? (
        <div className="empty">승인을 기다리는 항목이 없습니다.</div>
      ) : (
        <div className="tblwrap">
          <table className="tbl">
            <caption className="sr-only">승인 대기 목록</caption>
            <thead>
              <tr><th scope="col">요청 시각</th><th scope="col">종류</th><th scope="col">제목</th><th scope="col">등록자</th><th scope="col">확인</th><th scope="col">처리</th></tr>
            </thead>
            <tbody>
              {shown.map((i) => (
                <tr key={`${i.type}:${i.id}`}>
                  <td className="nw">{fmtDateTime(i.submittedAt) || "—"}</td>
                  <td className="nw">{CONTENT_ENUM_KO[i.type] ?? i.type}</td>
                  <td>
                    <Link className="rowlink" href={hrefOf(i)}>{i.ref && <span className="lnocol" translate="no" style={{ marginRight: 6 }}>{i.ref}</span>}{i.titleKo || "(제목 없음)"}</Link>
                    {(i.needsImportReview || !i.zhPublished) && (
                      <div className="badges" style={{ marginTop: 0 }}>
                        {i.needsImportReview && <span className="bd pending">불러온 자료 검토 필요</span>}
                        {i.needsImportReview && i.status !== "pending" && <span className="bd">공개 후 수정됨</span>}
                        {!i.zhPublished && <span className="bd">중국어 번역 검수 대기</span>}
                      </div>
                    )}
                  </td>
                  <td>{OWNER_KO[i.owner.kind] ?? i.owner.kind}{i.owner.name ? ` · ${i.owner.name}` : ""}</td>
                  <td>{i.needsImportReview ? <span className="bd pending">검토 후 승인</span> : i.missingCount > 0 ? <span className="bd miss">미입력 {i.missingCount}</span> : i.missingCount === 0 ? <span className="bd pub">공개 가능</span> : <span className="fine">상세에서 확인</span>}</td>
                  <td className="nw">
                    <span className="acts-row">
                      <Link className="mini" href={hrefOf(i)}>열기</Link>
                      {i.type !== "LISTING" && i.missingCount === 0 && (
                        <button className="mini acc" disabled={busy === i.id} onClick={() => approve(i)} aria-label={`${i.titleKo ?? i.id} 승인`}>승인</button>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="fine">반려는 상세 화면에서 사유와 함께 합니다. 매물은 법정 표시 항목을 상세 화면에서 확인한 뒤 승인하세요. &lsquo;불러온 자료 검토 필요&rsquo; 매물은 상세 화면에서 검토 완료를 먼저 눌러야 승인할 수 있습니다.</p>
    </>
  );
}

/* ───────────────────────────── 여행사 ───────────────────────────── */

interface AgencyRow { id: string; name: string; nameZh: string; active: boolean; contactName: string; phoneMasked: string; createdAt: string; updatedAt: string }
interface AgencyFull extends AgencyRow {
  phone: string; wechatId: string; bankName: string; bankAccount: string; accountHolder: string; bizRegNo: string;
  /** optional homepage / landing page shown to customers (null = none) */
  linkUrl: string | null;
  users: { id: string; email: string | null; name: string | null; status: string; partnerSuspended?: boolean }[];
}
type AgencyFields = Pick<AgencyFull, "name" | "nameZh" | "contactName" | "phone" | "wechatId" | "bankName" | "bankAccount" | "accountHolder" | "bizRegNo"> & { linkUrl: string; active: boolean };
const EMPTY_AGENCY: AgencyFields = { name: "", nameZh: "", contactName: "", phone: "", wechatId: "", bankName: "", bankAccount: "", accountHolder: "", bizRegNo: "", linkUrl: "", active: true };
const AGENCY_TEXT: { key: Exclude<keyof AgencyFields, "active">; label: string; max: number; hint?: string }[] = [
  { key: "name", label: "여행사 이름 (한국어) *", max: 80 },
  { key: "nameZh", label: "중국어 이름", max: 80, hint: "고객 관광지·여행 상품 화면(중국어)에 표시. 비우면 한국어 이름" },
  { key: "contactName", label: "담당자", max: 60 },
  { key: "phone", label: "연락처", max: 30 },
  { key: "wechatId", label: "위챗 ID", max: 40 },
  { key: "linkUrl", label: "외부 링크 (선택 · 홈페이지)", max: 500, hint: "여행사가 직접 만든 홈페이지 주소 (https:// 또는 http://). 고객 관광지·여행 상품 화면에 새 창으로 열리는 버튼으로 표시. 비우면 표시 안 함" },
  { key: "bizRegNo", label: "사업자등록번호", max: 20, hint: "숫자와 - 만" },
  { key: "bankName", label: "정산 은행", max: 40 },
  { key: "bankAccount", label: "정산 계좌번호", max: 40, hint: "숫자와 - 만" },
  { key: "accountHolder", label: "예금주", max: 60 },
];

function AgencyForm({ initial, submitLabel, onSubmit }: { initial: AgencyFields; submitLabel: string; onSubmit: (changed: Partial<AgencyFields>) => Promise<void> }) {
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const changed = (Object.keys(v) as (keyof AgencyFields)[]).filter((k) => v[k] !== initial[k]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!v.name.trim()) return setErr(new Error("여행사 이름을 입력하세요."));
    setErr(null);
    setBusy(true);
    try {
      await onSubmit(Object.fromEntries(changed.map((k) => [k, typeof v[k] === "string" ? (v[k] as string).trim() : v[k]])) as Partial<AgencyFields>);
    } catch (e2) {
      setErr(e2);
    }
    setBusy(false);
  }
  return (
    <form className="f" onSubmit={submit} noValidate>
      <div className="grid2">
        {AGENCY_TEXT.map((f) => (
          <label key={f.key}>
            {f.label}
            <input
              value={v[f.key]} maxLength={f.max} lang={f.key === "nameZh" ? "zh-CN" : undefined}
              onChange={(e) => setV({ ...v, [f.key]: e.target.value })} aria-describedby={f.hint ? `ag-${f.key}` : undefined}
            />
            {f.hint && <span className="fine" id={`ag-${f.key}`}>{f.hint}</span>}
          </label>
        ))}
        <label className="chkrow">
          <input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />
          <span>거래 중 (끄면 여행사 계정이 바로 사용 중지되고 관광지·여행 상품이 고객 화면에서 숨겨집니다. 다시 켜면 그때 중지된 계정과 상품이 돌아옵니다)</span>
        </label>
      </div>
      <ErrorBox error={err} />
      <button className="mini pri" type="submit" disabled={busy || changed.length === 0} style={{ justifySelf: "start" }}>{busy ? "저장 중…" : submitLabel}</button>
    </form>
  );
}

/** /admin/agencies — list + create */
export function AgencyList() {
  const router = useRouter();
  const [rows, setRows] = useState<AgencyRow[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [open, setOpen] = useState(false);
  const load = useCallback(async () => {
    try {
      setRows((await api<{ items: AgencyRow[] }>("/api/admin/agencies")).items);
    } catch (e) {
      setErr(e);
      setRows([]);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
  }, [load]);
  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <h1 style={{ fontSize: 20, margin: 0 }}>여행사</h1>
        {!open && <button className="mini acc" onClick={() => setOpen(true)}>＋ 여행사 등록</button>}
      </div>
      {open && (
        <section className="asec" aria-labelledby="ag-new">
          <h2 id="ag-new">여행사 등록</h2>
          <AgencyForm
            initial={EMPTY_AGENCY}
            submitLabel="등록"
            onSubmit={async (b) => {
              const a = await api<AgencyFull>("/api/admin/agencies", { method: "POST", json: b });
              router.push(`/admin/agencies/${a.id}?new=1`);
            }}
          />
        </section>
      )}
      <ErrorBox error={err} />
      {rows === null ? (
        <div className="empty" role="status">불러오는 중…</div>
      ) : rows.length === 0 ? (
        <div className="empty">등록된 여행사가 없습니다.</div>
      ) : (
        <div className="tblwrap">
          <table className="tbl">
            <caption className="sr-only">여행사 목록</caption>
            <thead><tr><th scope="col">이름</th><th scope="col">담당자</th><th scope="col">연락처</th><th scope="col">상태</th><th scope="col">등록</th></tr></thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td><Link className="rowlink" href={`/admin/agencies/${a.id}`}>{a.name}</Link>{a.nameZh && <div className="fine" lang="zh-CN">{a.nameZh}</div>}</td>
                  <td>{a.contactName || "—"}</td>
                  <td translate="no">{a.phoneMasked || "—"}</td>
                  <td><span className={`bd ${a.active ? "approved" : "hidden"}`}>{a.active ? "거래 중" : "중지"}</span></td>
                  <td className="nw">{fmtDateTime(a.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="fine">여행사 정보에는 정산 계좌가 있어 상세를 열 때마다 열람 기록이 남습니다.</p>
    </>
  );
}

/** /admin/agencies/:id — edit + AGENCY login accounts */
export function AgencyDetail({ id, justCreated }: { id: string; justCreated: boolean }) {
  const me = useMe();
  const [a, setA] = useState<AgencyFull | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(justCreated ? "여행사를 등록했습니다. 아래에서 여행사 로그인 계정을 만드세요." : null);
  const [uOpen, setUOpen] = useState(false);
  const [uBusy, setUBusy] = useState(false);
  const [uErr, setUErr] = useState<unknown>(null);
  const load = useCallback(async () => {
    try {
      setA(await api<AgencyFull>(`/api/admin/agencies/${id}`));
    } catch (e) {
      setErr(e);
    }
  }, [id]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    load();
  }, [load]);

  async function createUser(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const body = {
      role: "AGENCY", agencyId: id,
      email: String(fd.get("email") ?? "").trim(), name: String(fd.get("name") ?? "").trim(), password: String(fd.get("password") ?? ""),
      phone: String(fd.get("phone") ?? "").trim() || null,
    };
    if (!body.email || !body.name || !body.password) return setUErr(new Error("이메일, 이름, 처음 비밀번호를 입력하세요."));
    setUErr(null);
    setUBusy(true);
    try {
      await api("/api/admin/users", { method: "POST", json: body });
      setUOpen(false);
      setOk(`여행사 계정 ${body.email}을 만들었습니다. 이메일과 처음 비밀번호를 따로 전달하세요.`);
      await load();
    } catch (e2) {
      setUErr(e2);
    }
    setUBusy(false);
  }

  if (err) return (<><p><Link className="mini" href="/admin/agencies">← 여행사 목록</Link></p><ErrorBox error={err} /></>);
  if (!a) return <div className="empty" role="status">불러오는 중…</div>;
  const fields: AgencyFields = { name: a.name, nameZh: a.nameZh, contactName: a.contactName, phone: a.phone, wechatId: a.wechatId, bankName: a.bankName, bankAccount: a.bankAccount, accountHolder: a.accountHolder, bizRegNo: a.bizRegNo, linkUrl: a.linkUrl ?? "", active: a.active };
  return (
    <>
      <p style={{ margin: "0 0 10px" }}><Link className="mini" href="/admin/agencies">← 여행사 목록</Link></p>
      <h1 style={{ fontSize: 20, margin: "0 0 10px" }}>{a.name} <span className={`bd ${a.active ? "approved" : "hidden"}`}>{a.active ? "거래 중" : "중지"}</span></h1>
      {ok && <p className="msg-ok" role="status">{ok}</p>}
      <section className="asec" aria-labelledby="ag-edit">
        <h2 id="ag-edit">여행사 정보</h2>
        <AgencyForm
          key={a.updatedAt}
          initial={fields}
          submitLabel="저장"
          onSubmit={async (b) => {
            if (b.active === false && a.active && !(await confirmDeactivation("agency", id, a.name))) return;
            const r = await api<AgencyFull & { accountChange?: { suspended: number; restored: number; notRestored: number } }>(`/api/admin/agencies/${id}`, { method: "PATCH", json: b });
            setA(r);
            const c = r.accountChange;
            setOk(
              c && b.active === false ? `거래 중지했습니다. 여행사 계정 ${c.suspended}개를 사용 중지했고, 관광지·여행 상품은 고객 화면에서 숨겨집니다.`
                : c && b.active === true ? `거래를 다시 시작했습니다. 거래 중지 때 멈춘 계정 ${c.restored}개를 다시 사용할 수 있습니다.`
                  : "저장했습니다.",
            );
          }}
        />
      </section>
      <section className="asec" aria-labelledby="ag-users">
        <h2 id="ag-users">여행사 로그인 계정</h2>
        <p className="fine" style={{ marginTop: 0 }}>여행사는 이 계정으로 /admin 에 로그인해 자기 관광지·여행 상품만 등록·수정합니다. 공개는 운영자 승인 후입니다.</p>
        {a.users.length ? (
          <ul className="hist">
            {a.users.map((u) => <li key={u.id}><b>{u.name}</b> <span translate="no">{u.email}</span> <span className="fine">· {u.status === "ACTIVE" ? "사용 중" : u.partnerSuspended ? "거래 중지로 사용 중지 (거래 재개 때 복구)" : "비활성"}</span></li>)}
          </ul>
        ) : (
          <p className="fine">연결된 계정이 없습니다.</p>
        )}
        {me.permissions.includes("user:manage") && (!uOpen ? (
          <button className="mini" onClick={() => setUOpen(true)}>＋ 여행사 계정 만들기</button>
        ) : (
          <form className="f" onSubmit={createUser} noValidate style={{ marginTop: 8 }}>
            <div className="grid2">
              <label>이메일 *<input name="email" type="email" autoComplete="off" maxLength={200} required /></label>
              <label>이름 *<input name="name" maxLength={60} required defaultValue={a.contactName} /></label>
              <label>
                처음 비밀번호 *
                <input name="password" type="password" autoComplete="new-password" minLength={10} maxLength={128} required aria-describedby="ag-pw" />
                <span className="fine" id="ag-pw">10자 이상</span>
              </label>
              <label>휴대폰 (알림용, 선택)<input name="phone" type="tel" maxLength={30} /></label>
            </div>
            <ErrorBox error={uErr} />
            <div className="acts-row">
              <button className="mini pri" type="submit" disabled={uBusy}>{uBusy ? "만드는 중…" : "계정 만들기"}</button>
              <button className="mini" type="button" onClick={() => setUOpen(false)}>취소</button>
            </div>
          </form>
        ))}
      </section>
      <p className="fine">관광지·여행 상품은 <Link href="/admin/content/tours">콘텐츠</Link>에서 이 여행사를 지정해 등록할 수 있습니다.</p>
    </>
  );
}
